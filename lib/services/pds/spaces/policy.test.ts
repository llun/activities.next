import type { PdsSpaceMember } from '@/lib/database/domains/pds/types'

import {
  arePdsSpaceMembersPublished,
  assertNotPdsSpacePolicyRecord,
  decidePdsSpaceRead,
  doesPdsSpacePolicyOnlyClose,
  isPdsMemberspace,
  isPdsSpacePolicyPublished,
  isSamePdsSpacePolicyType,
  mayWritePdsSpace,
  normalizePdsSpacePolicy,
  pdsSpaceMemberRecordKey
} from './policy'

const PERSONAL = { $type: 'com.atproto.personalspace.policy' }
const MEMBERSPACE = 'com.atproto.memberspace.policy'
const APP = 'https://app.example/client.json'
const AUTHORITY = 'did:plc:authority'
const OTHER = 'did:plc:other'

const memberspace = (fields: Record<string, unknown> = {}) =>
  normalizePdsSpacePolicy({ $type: MEMBERSPACE, ...fields })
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
  })

  it('refuses a policy it cannot enforce', () => {
    for (const policy of [
      { $type: 'com.atproto.managedspace.policy', managingApp: 'did:web:x#y' },
      { $type: 'com.example.policy' }
    ]) {
      expect(() => normalizePdsSpacePolicy(policy)).toThrow(
        expect.objectContaining({ code: 'UnsupportedPolicy' })
      )
    }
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
      { $type: MEMBERSPACE, allowedApps: [`${APP}/${'x'.repeat(2048)}`] }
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

  it('is nobody under a stored policy it cannot read', () => {
    for (const policy of [
      null,
      '',
      '{',
      '{"$type":"com.atproto.managedspace.policy"}',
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
    ['the old policy cannot be read', '{', memberspace()]
  ])('is false when %s', (_, from, to) => {
    expect(doesPdsSpacePolicyOnlyClose(from, to)).toBe(false)
  })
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
