import type { Database } from '@/lib/database/types'
import { fetchEphemeralRemoteStatus } from '@/lib/services/statuses/fetchEphemeralRemoteStatus'
import type { Actor } from '@/lib/types/domain/actor'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

const {
  mockGetNote,
  mockIsLocalFederationDomain,
  mockCanFederateWithDomain,
  mockGetFederationSigningActorSafe,
  mockRecordRemoteActorBestEffort,
  mockGetActorPerson,
  mockConfirmActorHandle
} = vi.hoisted(() => ({
  mockGetNote: vi.fn(),
  mockIsLocalFederationDomain: vi.fn(),
  mockCanFederateWithDomain: vi.fn(),
  mockGetFederationSigningActorSafe: vi.fn(),
  mockRecordRemoteActorBestEffort: vi.fn(),
  mockGetActorPerson: vi.fn(),
  mockConfirmActorHandle: vi.fn()
}))

vi.mock('@/lib/activities', () => ({
  getNote: mockGetNote
}))

vi.mock('@/lib/activities/getActorPerson', () => ({
  getActorPerson: mockGetActorPerson
}))

vi.mock('@/lib/activities/confirmActorHandle', () => ({
  confirmActorHandle: mockConfirmActorHandle
}))

vi.mock('@/lib/services/federation/domainPolicy', () => ({
  isLocalFederationDomain: mockIsLocalFederationDomain,
  canFederateWithDomain: mockCanFederateWithDomain
}))

vi.mock('@/lib/services/federation/getFederationSigningActor', () => ({
  getFederationSigningActorSafe: mockGetFederationSigningActorSafe
}))

vi.mock('@/lib/services/actors/refreshRemoteActor', () => ({
  recordRemoteActorBestEffort: mockRecordRemoteActorBestEffort
}))

const statusUrl = 'https://toot.io/users/devstorm/statuses/117434164364383111'
const authorId = 'https://toot.io/users/devstorm'
const signingActor = { id: 'https://local.test/actor' } as Actor
const author = {
  id: authorId,
  username: 'devstorm',
  domain: 'toot.io',
  name: 'Dev Storm',
  followersUrl: `${authorId}/followers`,
  inboxUrl: `${authorId}/inbox`,
  sharedInboxUrl: 'https://toot.io/inbox',
  followingCount: 0,
  followersCount: 0,
  statusCount: 0,
  lastStatusAt: null,
  createdAt: 1,
  updatedAt: 1,
  publicKey: 'public-key'
} as Actor
const viewer = { id: 'https://local.test/users/me' } as Actor
const person = {
  id: authorId,
  type: 'Person',
  preferredUsername: 'devstorm',
  name: 'Dev Storm',
  inbox: `${authorId}/inbox`,
  followers: `${authorId}/followers`,
  published: '2020-01-01T00:00:00Z'
}

const makeNote = (overrides: Record<string, unknown> = {}) => ({
  id: statusUrl,
  type: 'Note',
  attributedTo: authorId,
  content: '<p>Hola mundo</p>',
  published: '2026-01-01T00:00:00Z',
  to: [ACTIVITY_STREAM_PUBLIC],
  cc: [`${authorId}/followers`],
  ...overrides
})

const mockGetActorFromId = vi.fn()
const database = {
  getActorFromId: mockGetActorFromId
} as unknown as Database

const fetchStatus = (statusId = statusUrl) =>
  fetchEphemeralRemoteStatus({ database, requester: null, statusId })

describe('fetchEphemeralRemoteStatus', () => {
  beforeEach(() => {
    for (const mock of [
      mockGetNote,
      mockIsLocalFederationDomain,
      mockCanFederateWithDomain,
      mockGetFederationSigningActorSafe,
      mockRecordRemoteActorBestEffort,
      mockGetActorFromId,
      mockGetActorPerson,
      mockConfirmActorHandle
    ]) {
      mock.mockReset()
    }
    mockIsLocalFederationDomain.mockResolvedValue(false)
    mockCanFederateWithDomain.mockResolvedValue(true)
    mockGetFederationSigningActorSafe.mockResolvedValue(signingActor)
    mockGetNote.mockResolvedValue(makeNote())
    mockGetActorFromId.mockResolvedValue(author)
    mockRecordRemoteActorBestEffort.mockResolvedValue(null)
  })

  it('signs a signed-out request for the domain it came in on', async () => {
    const requester = { domain: 'paid.example' }
    await fetchEphemeralRemoteStatus({
      database,
      requester,
      statusId: statusUrl
    })
    expect(mockGetFederationSigningActorSafe).toHaveBeenCalledWith(
      database,
      expect.any(String),
      requester
    )
  })

  it('returns a public remote note fetched with the instance signer, without storing it', async () => {
    const status = await fetchStatus()

    expect(mockGetNote).toHaveBeenCalledWith({
      statusId: statusUrl,
      signingActor
    })
    expect(status).toMatchObject({
      id: statusUrl,
      actorId: authorId,
      actor: {
        id: authorId,
        username: 'devstorm',
        domain: 'toot.io',
        name: 'Dev Storm'
      }
    })
    expect(mockRecordRemoteActorBestEffort).not.toHaveBeenCalled()
  })

  it('returns an unlisted remote note', async () => {
    mockGetNote.mockResolvedValue(
      makeNote({ to: [`${authorId}/followers`], cc: [ACTIVITY_STREAM_PUBLIC] })
    )
    expect(await fetchStatus()).toMatchObject({ id: statusUrl })
  })

  it.each([
    {
      description: 'an unknown publicId',
      statusId: '01928b1e-7c2f-7a00-8000-000000000000'
    },
    { description: 'a non-http URL', statusId: 'ftp://toot.io/statuses/1' }
  ])('returns null without fetching for $description', async ({ statusId }) => {
    expect(await fetchStatus(statusId)).toBeNull()
    expect(mockGetNote).not.toHaveBeenCalled()
  })

  it('returns null without fetching for a local domain', async () => {
    mockIsLocalFederationDomain.mockResolvedValue(true)
    expect(await fetchStatus()).toBeNull()
    expect(mockGetNote).not.toHaveBeenCalled()
  })

  it('returns null without fetching when the request domain may not federate', async () => {
    mockCanFederateWithDomain.mockResolvedValue(false)
    expect(await fetchStatus()).toBeNull()
    expect(mockGetNote).not.toHaveBeenCalled()
  })

  it('returns null when the author domain may not federate', async () => {
    mockCanFederateWithDomain.mockImplementation(
      async (_database: Database, value: string) => value !== authorId
    )
    expect(await fetchStatus()).toBeNull()
    expect(mockGetNote).toHaveBeenCalled()
  })

  it('returns null when the fetch fails', async () => {
    mockGetNote.mockResolvedValue(null)
    expect(await fetchStatus()).toBeNull()
  })

  it('returns null when the fetch throws', async () => {
    mockGetNote.mockRejectedValue(new Error('boom'))
    expect(await fetchStatus()).toBeNull()
  })

  it('returns null when the fetched id is on another origin', async () => {
    mockGetNote.mockResolvedValue(
      makeNote({
        id: 'https://evil.example/users/devstorm/statuses/1',
        attributedTo: 'https://evil.example/users/devstorm'
      })
    )
    expect(await fetchStatus()).toBeNull()
  })

  it('accepts a fetched id that is a same-origin alias of the requested URL', async () => {
    const requested = 'https://toot.io/@devstorm/117434164364383111'
    expect(await fetchStatus(requested)).toMatchObject({ id: statusUrl })
  })

  it('returns null when the author is on another origin than the note', async () => {
    mockGetNote.mockResolvedValue(
      makeNote({ attributedTo: 'https://local.test/users/alice' })
    )
    expect(await fetchStatus()).toBeNull()
    expect(mockGetActorFromId).not.toHaveBeenCalled()
  })

  it.each([
    {
      description: 'followers-only',
      to: [`${authorId}/followers`],
      cc: []
    },
    { description: 'direct', to: [viewer.id], cc: [] }
  ])('returns null for a $description note', async ({ to, cc }) => {
    mockGetNote.mockResolvedValue(makeNote({ to, cc }))
    expect(await fetchStatus()).toBeNull()
    expect(mockGetActorFromId).not.toHaveBeenCalled()
    expect(mockRecordRemoteActorBestEffort).not.toHaveBeenCalled()
  })

  it('records a missing author with the instance signer', async () => {
    mockGetActorFromId.mockResolvedValue(undefined)
    mockRecordRemoteActorBestEffort.mockResolvedValue(author)

    expect(await fetchStatus()).toMatchObject({ id: statusUrl })
    expect(mockRecordRemoteActorBestEffort).toHaveBeenCalledWith({
      actorId: authorId,
      database,
      signingActor
    })
  })

  it('returns null when a missing author cannot be recorded', async () => {
    mockGetActorFromId.mockResolvedValue(undefined)
    mockRecordRemoteActorBestEffort.mockResolvedValue(null)
    expect(await fetchStatus()).toBeNull()
  })

  it('hydrates a missing author in memory without writing when persistActor is false', async () => {
    mockGetActorFromId.mockResolvedValue(undefined)
    mockGetActorPerson.mockResolvedValue(person)
    mockConfirmActorHandle.mockResolvedValue({
      username: 'devstorm',
      domain: 'toot.io'
    })

    const status = await fetchEphemeralRemoteStatus({
      database,
      requester: null,
      statusId: statusUrl,
      persistActor: false
    })

    expect(status).toMatchObject({
      id: statusUrl,
      actorId: authorId,
      actor: {
        id: authorId,
        username: 'devstorm',
        domain: 'toot.io',
        name: 'Dev Storm'
      }
    })
    expect(mockGetActorPerson).toHaveBeenCalledWith({
      actorId: authorId,
      signingActor
    })
    expect(mockConfirmActorHandle).toHaveBeenCalledWith({
      database,
      actorId: authorId,
      username: 'devstorm',
      webfinger: undefined
    })
    // No actor row, no collection sync, no profile-link job.
    expect(mockRecordRemoteActorBestEffort).not.toHaveBeenCalled()
  })

  it('still records a missing author when persistActor is true', async () => {
    mockGetActorFromId.mockResolvedValue(undefined)
    mockRecordRemoteActorBestEffort.mockResolvedValue(author)

    expect(
      await fetchEphemeralRemoteStatus({
        database,
        requester: null,
        statusId: statusUrl,
        persistActor: true
      })
    ).toMatchObject({ id: statusUrl })
    expect(mockRecordRemoteActorBestEffort).toHaveBeenCalledWith({
      actorId: authorId,
      database,
      signingActor
    })
    expect(mockGetActorPerson).not.toHaveBeenCalled()
  })

  it('returns null when the in-memory author is on another origin', async () => {
    mockGetActorFromId.mockResolvedValue(undefined)
    mockGetActorPerson.mockResolvedValue({
      ...person,
      id: 'https://evil.example/users/devstorm'
    })

    expect(
      await fetchEphemeralRemoteStatus({
        database,
        requester: null,
        statusId: statusUrl,
        persistActor: false
      })
    ).toBeNull()
    expect(mockConfirmActorHandle).not.toHaveBeenCalled()
  })

  it('returns null when the in-memory author handle does not confirm', async () => {
    mockGetActorFromId.mockResolvedValue(undefined)
    mockGetActorPerson.mockResolvedValue(person)
    mockConfirmActorHandle.mockResolvedValue(null)

    expect(
      await fetchEphemeralRemoteStatus({
        database,
        requester: null,
        statusId: statusUrl,
        persistActor: false
      })
    ).toBeNull()
  })

  it('canonicalises a same-origin alias attributedTo to the resolved actor id', async () => {
    const aliasActorId = 'https://toot.io/@devstorm'
    mockGetNote.mockResolvedValue(makeNote({ attributedTo: aliasActorId }))
    mockGetActorFromId.mockResolvedValue(undefined)
    mockGetActorPerson.mockResolvedValue(person)
    mockConfirmActorHandle.mockResolvedValue({
      username: 'devstorm',
      domain: 'toot.io'
    })

    const status = await fetchEphemeralRemoteStatus({
      database,
      requester: null,
      statusId: statusUrl,
      persistActor: false
    })

    expect(status?.actorId).toBe(authorId)
    expect(status?.actor?.id).toBe(authorId)
  })
})
