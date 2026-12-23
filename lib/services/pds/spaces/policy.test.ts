import type { PdsSpaceMember } from '@/lib/database/domains/pds/types'

import {
  type PdsManagingAppAnswer,
  arePdsSpaceMembersPublished,
  assertNotPdsSpacePolicyRecord,
  decidePdsSpaceRead,
  doesPdsSpacePolicyOnlyClose,
  hasOwnPdsSpaceShare,
  isPdsMemberspace,
  isPdsSpacePolicyPublished,
  isSamePdsSpacePolicyType,
  mayWritePdsSpace,
  normalizePdsSpacePolicy,
  pdsSpaceMemberRecordKey,
  readPdsManagingApp
} from './policy'

const PERSONAL = { $type: 'com.atproto.personalspace.policy' }
const MEMBERSPACE = 'com.atproto.memberspace.policy'
const MANAGEDSPACE = 'com.atproto.managedspace.policy'
const MANAGER = 'did:web:manager.example#access'
const APP = 'https://app.example/client.json'
const AUTHORITY = 'did:plc:authority'
const OTHER = 'did:plc:other'

const memberspace = (fields: Record<string, unknown> = {}) =>
  normalizePdsSpacePolicy({ $type: MEMBERSPACE, ...fields })
const managedspace = (fields: Record<string, unknown> = {}) =>
  normalizePdsSpacePolicy({
    $type: MANAGEDSPACE,
    managingApp: MANAGER,
    ...fields
  })
const entry = (canRead: boolean, canWrite: boolean): PdsSpaceMember => ({
  memberDid: OTHER,
  canRead,
  canWrite
})

describe('normalizePdsSpacePolicy', () => {
  it('fills in the defaults and drops what it does not know', () => {
    expect(JSON.parse(memberspace({ extra: 1 }))).toEqual({
      $type: MEMBERSPACE,
      publicRead: false,
      publicWrite: false,
      publishPolicy: false,
      publishMembers: false
    })
    expect(JSON.parse(memberspace({ allowedApps: [APP] }))).toMatchObject({
      allowedApps: [APP]
    })
    expect(normalizePdsSpacePolicy({ ...PERSONAL, publicRead: true })).toBe(
      JSON.stringify(PERSONAL)
    )
    expect(JSON.parse(managedspace({ allowedApps: [APP] }))).toEqual({
      $type: MANAGEDSPACE,
      managingApp: MANAGER,
      publishPolicy: false
    })
  })

  it('refuses a policy it cannot enforce', () => {
    expect(() =>
      normalizePdsSpacePolicy({ $type: 'com.example.policy' })
    ).toThrow(expect.objectContaining({ code: 'UnsupportedPolicy' }))
    for (const policy of [
      null,
      'x',
      [],
      {},
      { $type: MEMBERSPACE, publicRead: 'true' },
      { $type: MEMBERSPACE, publicWrite: null },
      { $type: MEMBERSPACE, allowedApps: APP },
      { $type: MEMBERSPACE, allowedApps: ['not a uri'] },
      { $type: MEMBERSPACE, allowedApps: Array(101).fill(APP) },
      { $type: MEMBERSPACE, allowedApps: [`${APP}/${'x'.repeat(2048)}`] },
      { $type: MANAGEDSPACE, managingApp: MANAGER, publishPolicy: 'true' },
      ...[
        undefined,
        'did:web:manager.example',
        '#access',
        'did:web:manager.example#',
        'did:web:manager.example#a#b',
        'did:key:zQ3shX#access',
        'https://manager.example#access',
        `did:web:manager.example#${'x'.repeat(1024)}`
      ].map((managingApp) => ({ $type: MANAGEDSPACE, managingApp }))
    ]) {
      expect(() => normalizePdsSpacePolicy(policy)).toThrow(
        expect.objectContaining({ code: 'InvalidRequest' })
      )
    }
  })
})

describe('who a policy lets in', () => {
  const readsAs = (did: string | undefined, clientId?: string) =>
    decidePdsSpaceRead({ authorityDid: AUTHORITY, did }, clientId)
  const writesAs = (did: string) =>
    mayWritePdsSpace({ authorityDid: AUTHORITY, did })

  it('is the authority alone in a personal space', () => {
    const policy = JSON.stringify(PERSONAL)
    expect(readsAs(AUTHORITY)(policy, null)).toBe('allowed')
    expect(writesAs(AUTHORITY)(policy, null)).toBe(true)
    // Even with a member row left behind.
    for (const member of [null, entry(true, true)]) {
      expect(readsAs(OTHER)(policy, member)).toBe('accountRefused')
      expect(readsAs(undefined)(policy, member)).toBe('accountRefused')
      expect(writesAs(OTHER)(policy, member)).toBe(false)
    }
  })

  it.each([
    // [publicRead, publicWrite, member, may read, may write]
    [false, false, null, false, false],
    [false, false, entry(true, false), true, false],
    [false, false, entry(false, true), false, true],
    [false, false, entry(false, false), false, false],
    [true, false, null, true, false],
    [true, false, entry(false, false), true, false],
    [false, true, null, false, true],
    [false, true, entry(true, false), true, false],
    [false, true, entry(false, false), false, false],
    [true, true, null, true, true]
  ])(
    'with publicRead %s, publicWrite %s and entry %j: read %s, write %s',
    (publicRead, publicWrite, member, read, write) => {
      const policy = memberspace({ publicRead, publicWrite })
      expect(readsAs(OTHER)(policy, member)).toBe(
        read ? 'allowed' : 'accountRefused'
      )
      expect(writesAs(OTHER)(policy, member)).toBe(write)
      expect(readsAs(AUTHORITY)(policy, null)).toBe('allowed')
      expect(writesAs(AUTHORITY)(policy, null)).toBe(true)
      expect(readsAs(undefined)(policy, null)).toBe(
        publicRead ? 'allowed' : 'accountRefused'
      )
    }
  )

  it('asks for the app after the account, of the authority too', () => {
    const policy = memberspace({ allowedApps: [APP] })
    const reader = entry(true, false)
    expect(readsAs(OTHER, APP)(policy, reader)).toBe('allowed')
    for (const client of [undefined, `${APP}/`, 'https://other.example']) {
      expect(readsAs(OTHER, client)(policy, reader)).toBe('appRefused')
      expect(readsAs(AUTHORITY, client)(policy, null)).toBe('appRefused')
      expect(readsAs(OTHER, client)(policy, null)).toBe('accountRefused')
    }
    expect(readsAs(OTHER, APP)(memberspace({ allowedApps: [] }), reader)).toBe(
      'appRefused'
    )
  })

  it('is whom the app of a managed space says, while the space names that app', () => {
    const policy = managedspace()
    const caller = { authorityDid: AUTHORITY, did: OTHER }
    const answer = (fields: Partial<PdsManagingAppAnswer>) => ({
      managingApp: MANAGER,
      read: false,
      write: false,
      ...fields
    })
    const decide = (
      given: PdsManagingAppAnswer | null,
      stored = policy,
      // A member row left behind says nothing.
      member: PdsSpaceMember | null = entry(true, true)
    ) => [
      decidePdsSpaceRead(caller, undefined, given)(stored, member),
      mayWritePdsSpace(caller, given)(stored, member)
    ]
    const both = answer({ read: true, write: true })
    expect(decide(null)).toEqual(['unanswered', 'unanswered'])
    expect(decide(both)).toEqual(['allowed', true])
    expect(decide(answer({ read: true }))).toEqual(['allowed', false])
    expect(decide(answer({ write: true }))).toEqual(['accountRefused', true])
    expect(decide(answer({}))).toEqual(['accountRefused', false])
    // Another app's answer, or one for a space no app manages any more.
    for (const managingApp of [
      'did:web:manager.example#other',
      'did:web:other.example#access'
    ]) {
      expect(decide(both, managedspace({ managingApp }))).toEqual([
        'unanswered',
        'unanswered'
      ])
    }
    expect(decide(both, JSON.stringify(PERSONAL))).toEqual([
      'accountRefused',
      false
    ])
    expect(decide(both, memberspace(), null)).toEqual(['accountRefused', false])
    expect(decide(both, '{')).toEqual(['accountRefused', false])
    // The authority needs no app, and one that names no account is asked about.
    expect(readsAs(AUTHORITY)(policy, null)).toBe('allowed')
    expect(writesAs(AUTHORITY)(policy, null)).toBe(true)
    expect(readsAs(undefined)(policy, null)).toBe('unanswered')
  })

  it('is nobody under a stored policy it cannot read', () => {
    for (const policy of [
      null,
      '',
      '{',
      `{"$type":"${MANAGEDSPACE}"}`,
      `{"$type":"${MANAGEDSPACE}","managingApp":"did:web:x"}`,
      `{"$type":"${MEMBERSPACE}","publicRead":1}`
    ]) {
      expect(readsAs(OTHER)(policy, entry(true, true))).toBe('accountRefused')
      expect(readsAs(AUTHORITY)(policy, null)).toBe('accountRefused')
      expect(writesAs(OTHER)(policy, entry(true, true))).toBe(false)
      expect(writesAs(AUTHORITY)(policy, null)).toBe(false)
    }
  })
})

it('says what a policy publishes, and whether two are of one type', () => {
  const both = memberspace({ publishPolicy: true, publishMembers: true })
  const personal = JSON.stringify(PERSONAL)
  expect([both, memberspace(), personal, null].map(isPdsMemberspace)).toEqual([
    true,
    true,
    false,
    false
  ])
  for (const published of [
    isPdsSpacePolicyPublished,
    arePdsSpaceMembersPublished
  ]) {
    expect([both, memberspace(), personal].map(published)).toEqual([
      true,
      false,
      false
    ])
  }
  expect(isSamePdsSpacePolicyType(both, memberspace())).toBe(true)
  expect(isSamePdsSpacePolicyType(both, personal)).toBe(false)

  const managed = managedspace({ publishPolicy: true })
  expect(isPdsSpacePolicyPublished(managed)).toBe(true)
  expect(isPdsSpacePolicyPublished(managedspace())).toBe(false)
  expect(arePdsSpaceMembersPublished(managed)).toBe(false)
  expect(isPdsMemberspace(managed)).toBe(false)
  expect(isSamePdsSpacePolicyType(managed, managedspace())).toBe(true)
  expect(isSamePdsSpacePolicyType(managed, both)).toBe(false)
  expect([managed, both, personal, null, '{'].map(readPdsManagingApp)).toEqual([
    MANAGER,
    null,
    null,
    null,
    null
  ])
})

describe('doesPdsSpacePolicyOnlyClose', () => {
  const personal = JSON.stringify(PERSONAL)
  const open = { publicRead: true, publicWrite: true }
  const [A, B] = [APP, 'https://b.example/client.json']

  it.each<[string, string, string]>([
    ['reading ends', memberspace(open), memberspace({ publicWrite: true })],
    ['writing ends', memberspace(open), memberspace({ publicRead: true })],
    ['only some apps', memberspace(), memberspace({ allowedApps: [A] })],
    [
      'fewer apps',
      memberspace({ allowedApps: [A, B] }),
      memberspace({ allowedApps: [B] })
    ],
    [
      'nobody but the authority',
      memberspace({ publishMembers: true }),
      personal
    ],
    ['nobody but the authority, for an app', managedspace(), personal],
    [
      'and less is shown',
      memberspace({ ...open, publishPolicy: true, publishMembers: true }),
      memberspace()
    ]
  ])('is true when %s', (_, from, to) => {
    expect(doesPdsSpacePolicyOnlyClose(from, to)).toBe(true)
    expect(doesPdsSpacePolicyOnlyClose(to, from)).toBe(false)
  })

  it.each<[string, string | null, string]>([
    ['nothing changes', memberspace(open), memberspace(open)],
    [
      'the apps change order',
      memberspace({ allowedApps: [A, B] }),
      memberspace({ allowedApps: [B, A] })
    ],
    [
      'one app replaces another',
      memberspace({ allowedApps: [A] }),
      memberspace({ allowedApps: [B] })
    ],
    [
      'any app may come in',
      memberspace({ publicRead: true, allowedApps: [A] }),
      memberspace()
    ],
    [
      'reading ends and writing starts',
      memberspace({ publicRead: true }),
      memberspace({ publicWrite: true })
    ],
    [
      'the policy is published too',
      memberspace(open),
      memberspace({ publishPolicy: true })
    ],
    [
      'the members are published too',
      memberspace(open),
      memberspace({ publishMembers: true })
    ],
    [
      'only less is shown',
      memberspace({ publishMembers: true }),
      memberspace()
    ],
    ['the space was personal', personal, memberspace()],
    // The owner's own account may then come in from any app.
    [
      'the app list goes with the members',
      memberspace({ allowedApps: [A] }),
      personal
    ],
    ['an app comes to decide', memberspace(open), managedspace()],
    ['an app decides no more', managedspace(), memberspace()],
    [
      'another app comes to decide',
      managedspace(),
      managedspace({ managingApp: 'did:web:other.example#access' })
    ],
    ['the new policy cannot be read', memberspace(open), '{'],
    ['the old policy cannot be read', '{', memberspace()]
  ])('is false when %s', (_, from, to) => {
    expect(doesPdsSpacePolicyOnlyClose(from, to)).toBe(false)
  })
})

it('gives a member, and anyone an app let in, a share of its own', () => {
  const open = memberspace({ publicRead: true, publicWrite: true })
  expect(hasOwnPdsSpaceShare(open, entry(true, false))).toBe(true)
  expect(hasOwnPdsSpaceShare(open, null)).toBe(false)
  expect(hasOwnPdsSpaceShare(managedspace(), null)).toBe(true)
})

it('spells the record key of a member', () => {
  expect(pdsSpaceMemberRecordKey(OTHER)).toBe(OTHER)
  expect(pdsSpaceMemberRecordKey('did:web:localhost%3A2583')).toBe(
    'did:web:localhost:2583'
  )
  expect(pdsSpaceMemberRecordKey('did:web:a%2Fb')).toBeNull()
})

it('keeps the published collections from direct writes', () => {
  for (const collection of [
    'com.atproto.space.policy',
    'com.atproto.memberspace.member'
  ]) {
    expect(() => assertNotPdsSpacePolicyRecord(collection)).toThrow(
      expect.objectContaining({ code: 'InvalidRequest' })
    )
  }
  expect(() => assertNotPdsSpacePolicyRecord('com.example.note')).not.toThrow()
})
