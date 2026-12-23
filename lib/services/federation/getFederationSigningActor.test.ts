import { Database } from '@/lib/database/types'
import {
  FEDERATION_SIGNING_ACTOR_TYPE,
  FEDERATION_SIGNING_ACTOR_USERNAME
} from '@/lib/services/federation/instanceActor'
import { Actor } from '@/lib/types/domain/actor'
import { logger } from '@/lib/utils/logger'

import {
  getFederationSigningActor,
  getFederationSigningActorSafe,
  withSigningDomain
} from './getFederationSigningActor'

vi.mock('@/lib/utils/logger', () => ({
  logger: {
    warn: vi.fn()
  }
}))

const serviceActor = {
  id: 'https://example.com/users/__instance__',
  type: FEDERATION_SIGNING_ACTOR_TYPE,
  username: FEDERATION_SIGNING_ACTOR_USERNAME,
  domain: 'example.com',
  privateKey: 'service-private-key'
} as Actor

const userActor = {
  id: 'https://example.com/users/alice',
  type: 'Person',
  username: 'alice',
  domain: 'example.com',
  privateKey: 'user-private-key'
} as Actor

describe('getFederationSigningActor', () => {
  it('reuses an already resolved headless instance actor', async () => {
    const database = {
      getFederationSigningActor: vi.fn()
    } as unknown as Database

    await expect(
      getFederationSigningActor(database, serviceActor)
    ).resolves.toBe(serviceActor)
    expect(database.getFederationSigningActor).not.toHaveBeenCalled()
  })

  it('does not reuse a real user actor as the federation signing actor', async () => {
    const database = {
      getPaidDomainNames: vi.fn().mockResolvedValue([]),
      getFederationSigningActor: vi.fn().mockResolvedValue(serviceActor)
    } as unknown as Database

    await expect(getFederationSigningActor(database, userActor)).resolves.toBe(
      serviceActor
    )
    expect(database.getFederationSigningActor).toHaveBeenCalledTimes(1)
  })
})

describe('getFederationSigningActor for a requester', () => {
  const databaseWithPaidDomains = (paid: string[]) => {
    const mock = {
      getPaidDomainNames: vi.fn().mockResolvedValue(paid),
      getFederationSigningActor: vi.fn(
        async ({ domain }: { domain?: string } = {}) => ({
          ...serviceActor,
          domain: domain ?? 'primary.example'
        })
      )
    }
    return { mock, database: mock as unknown as Database }
  }

  it.each([
    ['a profile on a paid domain', { ...userActor, domain: 'paid.example' }],
    ['a delivery to a paid domain', { domain: 'PAID.example' }]
  ])('signs work for %s as that domain', async (_, requester) => {
    const { mock, database } = databaseWithPaidDomains(['paid.example'])
    await expect(
      getFederationSigningActor(database, requester)
    ).resolves.toMatchObject({ domain: 'paid.example' })
    expect(mock.getFederationSigningActor).toHaveBeenCalledExactlyOnceWith({
      domain: 'paid.example'
    })
  })

  it.each([
    ['a profile on a free domain', userActor, ['paid.example']],
    ['any profile while no domain is paid', userActor, []],
    ['no one profile', undefined, ['paid.example']],
    ['a delivery without a domain', { domain: undefined }, ['paid.example']]
  ])('signs work for %s as the primary', async (_, requester, paid) => {
    const { mock, database } = databaseWithPaidDomains(paid)
    await expect(
      getFederationSigningActor(database, requester)
    ).resolves.toMatchObject({ domain: 'primary.example' })
    // Called exactly as before paid domains: without a domain.
    expect(mock.getFederationSigningActor).toHaveBeenCalledExactlyOnceWith()
  })

  it('marks a queued job with a paid domain only', async () => {
    const { database } = databaseWithPaidDomains(['paid.example'])
    const message = { id: 'job', name: 'Job', data: {} }
    await expect(
      withSigningDomain(database, message, 'paid.example')
    ).resolves.toEqual({ ...message, signingDomain: 'paid.example' })
    await expect(
      withSigningDomain(database, message, 'example.com')
    ).resolves.toBe(message)
  })
})

describe('getFederationSigningActorSafe', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('returns the resolved signer without logging', async () => {
    const database = {
      getFederationSigningActor: vi.fn().mockResolvedValue(serviceActor)
    } as unknown as Database

    await expect(
      getFederationSigningActorSafe(database, 'for a test fetch')
    ).resolves.toBe(serviceActor)
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('degrades to undefined and warns with the caller context on failure', async () => {
    const database = {
      getFederationSigningActor: vi.fn().mockRejectedValue(new Error('down'))
    } as unknown as Database

    await expect(
      getFederationSigningActorSafe(database, 'for a test fetch')
    ).resolves.toBeUndefined()
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining('for a test fetch'),
        error: 'down'
      })
    )
  })
})
