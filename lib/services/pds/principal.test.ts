import { getPdsConfig } from '@/lib/config/blueskyPds'
import type { PdsRepo } from '@/lib/database/domains/pds/types'
import type { Database } from '@/lib/database/types'
import type { Actor } from '@/lib/types/domain/actor'

import {
  PdsAccountDeactivatedError,
  PdsAccountNotFoundError,
  PdsAccountTakedownError
} from './errors'
import {
  getHostedSessionPrincipal,
  requireActiveHostedPrincipal
} from './principal'

vi.mock('@/lib/config/blueskyPds', () => ({
  getPdsConfig: vi.fn()
}))

const DOMAIN = 'example.com'
const DID = 'did:web:alice.pds.example.com'

const setPdsConfig = (enabled = true) => {
  vi.mocked(getPdsConfig).mockReturnValue({
    [DOMAIN]: {
      domain: DOMAIN,
      enabled,
      hostname: 'pds.example.com',
      did: 'did:web:pds.example.com',
      allowEmails: [],
      allowActors: [],
      relays: [],
      clientSignIn: false,
      oauth: false,

      spaces: { enabled: false, allowDids: [] }
    }
  })
}

const makeRepo = (overrides: Partial<PdsRepo> = {}): PdsRepo => ({
  did: DID,
  actorId: 'actor-1',
  domain: DOMAIN,
  signingKeyDid: 'did:key:zSigning',
  rootCid: null,
  rev: null,
  status: 'active',
  handle: 'alice.pds.example.com',
  recoveryKeyDid: null,
  plcOperation: null,
  createdAt: 0,
  updatedAt: 0,
  ...overrides
})

const makeActor = (overrides: Record<string, unknown> = {}): Actor =>
  ({
    id: 'actor-1',
    username: 'alice',
    domain: DOMAIN,
    publicKey: 'pub',
    suspendedAt: null,
    deletionStatus: null,
    account: {
      id: 'account-1',
      email: 'alice@example.com',
      approvedAt: 1,
      disabledAt: null,
      verificationCode: '',
      emailVerified: true
    },
    ...overrides
  }) as unknown as Actor

// `actor` is the owner row; `statusActor` what the status loader answers
// (the owner's state by default, null when it fails closed).
const makeDatabase = ({
  repo = makeRepo(),
  actor = makeActor(),
  statusActor = actor
}: {
  repo?: PdsRepo | null
  actor?: Actor | null
  statusActor?: Actor | null
} = {}): Database =>
  ({
    getPdsRepo: vi.fn().mockResolvedValue(repo),
    getActorFromId: vi.fn().mockResolvedValue(actor),
    getPdsRepoStatusActor: vi.fn().mockResolvedValue(statusActor)
  }) as unknown as Database

const expectCode = async (
  promise: Promise<unknown>,
  code: string,
  errorClass: new (...args: never[]) => Error
) => {
  await expect(promise).rejects.toBeInstanceOf(errorClass)
  await expect(promise).rejects.toMatchObject({ code })
}

describe('requireActiveHostedPrincipal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setPdsConfig()
  })

  it('returns the repo for an active hosted account', async () => {
    const repo = makeRepo()
    const database = makeDatabase({ repo })

    await expect(
      requireActiveHostedPrincipal(database, { did: DID, domain: DOMAIN })
    ).resolves.toEqual({ repo })
    expect(database.getPdsRepoStatusActor).toHaveBeenCalledWith({ did: DID })
  })

  it('throws AccountNotFound when the domain PDS is disabled', async () => {
    setPdsConfig(false)
    await expectCode(
      requireActiveHostedPrincipal(makeDatabase(), {
        did: DID,
        domain: DOMAIN
      }),
      'AccountNotFound',
      PdsAccountNotFoundError
    )
  })

  it('throws AccountNotFound when the domain has no PDS config', async () => {
    vi.mocked(getPdsConfig).mockReturnValue(null)
    await expectCode(
      requireActiveHostedPrincipal(makeDatabase(), {
        did: DID,
        domain: DOMAIN
      }),
      'AccountNotFound',
      PdsAccountNotFoundError
    )
  })

  it('throws AccountNotFound when the repo does not exist', async () => {
    await expectCode(
      requireActiveHostedPrincipal(makeDatabase({ repo: null }), {
        did: DID,
        domain: DOMAIN
      }),
      'AccountNotFound',
      PdsAccountNotFoundError
    )
  })

  it('throws AccountNotFound when the repo belongs to another domain', async () => {
    await expectCode(
      requireActiveHostedPrincipal(
        makeDatabase({ repo: makeRepo({ domain: 'other.test' }) }),
        { did: DID, domain: DOMAIN }
      ),
      'AccountNotFound',
      PdsAccountNotFoundError
    )
  })

  it('throws AccountNotFound when the actor does not exist', async () => {
    await expectCode(
      requireActiveHostedPrincipal(makeDatabase({ actor: null }), {
        did: DID,
        domain: DOMAIN
      }),
      'AccountNotFound',
      PdsAccountNotFoundError
    )
  })

  // The status loader answers null for an owner with no account, or a merge
  // whose profile is gone or on another account: fail closed.
  it('throws AccountDeactivated when the status loader fails closed', async () => {
    await expectCode(
      requireActiveHostedPrincipal(makeDatabase({ statusActor: null }), {
        did: DID,
        domain: DOMAIN
      }),
      'AccountDeactivated',
      PdsAccountDeactivatedError
    )
  })

  it('throws AccountTakedown for a takendown repo', async () => {
    await expectCode(
      requireActiveHostedPrincipal(
        makeDatabase({ repo: makeRepo({ status: 'takendown' }) }),
        { did: DID, domain: DOMAIN }
      ),
      'AccountTakedown',
      PdsAccountTakedownError
    )
  })

  it('throws AccountTakedown for a suspended actor', async () => {
    await expectCode(
      requireActiveHostedPrincipal(
        makeDatabase({ actor: makeActor({ suspendedAt: 1 }) }),
        { did: DID, domain: DOMAIN }
      ),
      'AccountTakedown',
      PdsAccountTakedownError
    )
  })

  it('throws AccountTakedown for a disabled account', async () => {
    await expectCode(
      requireActiveHostedPrincipal(
        makeDatabase({
          actor: makeActor({
            account: {
              id: 'account-1',
              email: 'alice@example.com',
              approvedAt: 1,
              disabledAt: 1,
              verificationCode: '',
              emailVerified: true
            }
          })
        }),
        { did: DID, domain: DOMAIN }
      ),
      'AccountTakedown',
      PdsAccountTakedownError
    )
  })

  it('throws AccountDeactivated for a deactivated repo', async () => {
    await expectCode(
      requireActiveHostedPrincipal(
        makeDatabase({ repo: makeRepo({ status: 'deactivated' }) }),
        { did: DID, domain: DOMAIN }
      ),
      'AccountDeactivated',
      PdsAccountDeactivatedError
    )
  })

  it('fails closed on a repo status the code does not know', async () => {
    await expectCode(
      requireActiveHostedPrincipal(
        makeDatabase({
          repo: makeRepo({ status: 'suspended-later' as never })
        }),
        { did: DID, domain: DOMAIN }
      ),
      'AccountDeactivated',
      PdsAccountDeactivatedError
    )
  })

  it('throws AccountDeactivated for a deleting actor', async () => {
    await expectCode(
      requireActiveHostedPrincipal(
        makeDatabase({ actor: makeActor({ deletionStatus: 'deleting' }) }),
        { did: DID, domain: DOMAIN }
      ),
      'AccountDeactivated',
      PdsAccountDeactivatedError
    )
  })

  it('throws AccountDeactivated for an unapproved account', async () => {
    await expectCode(
      requireActiveHostedPrincipal(
        makeDatabase({
          actor: makeActor({
            account: {
              id: 'account-1',
              email: 'alice@example.com',
              approvedAt: null,
              disabledAt: null,
              verificationCode: '',
              emailVerified: true
            }
          })
        }),
        { did: DID, domain: DOMAIN }
      ),
      'AccountDeactivated',
      PdsAccountDeactivatedError
    )
  })

  it('throws AccountDeactivated for an unconfirmed account', async () => {
    await expectCode(
      requireActiveHostedPrincipal(
        makeDatabase({
          actor: makeActor({
            account: {
              id: 'account-1',
              email: 'alice@example.com',
              approvedAt: 1,
              disabledAt: null,
              verificationCode: 'code',
              emailVerified: false
            }
          })
        }),
        { did: DID, domain: DOMAIN }
      ),
      'AccountDeactivated',
      PdsAccountDeactivatedError
    )
  })

  it('throws AccountNotFound for a deleted repo', async () => {
    await expectCode(
      requireActiveHostedPrincipal(
        makeDatabase({ repo: makeRepo({ status: 'deleted' }) }),
        { did: DID, domain: DOMAIN }
      ),
      'AccountNotFound',
      PdsAccountNotFoundError
    )
  })

  it('throws AccountDeactivated when the account has moved out', async () => {
    await expectCode(
      requireActiveHostedPrincipal(
        makeDatabase({
          repo: makeRepo({
            handle: null,
            plcOperation: JSON.stringify({
              services: {
                atproto_pds: { endpoint: 'https://other.example' }
              }
            })
          })
        }),
        { did: DID, domain: DOMAIN }
      ),
      'AccountDeactivated',
      PdsAccountDeactivatedError
    )
  })

  it('reports AccountDeactivated for a moved-out repo even when it is takendown', async () => {
    await expectCode(
      requireActiveHostedPrincipal(
        makeDatabase({
          repo: makeRepo({
            status: 'takendown',
            handle: null,
            plcOperation: JSON.stringify({
              services: {
                atproto_pds: { endpoint: 'https://other.example' }
              }
            })
          })
        }),
        { did: DID, domain: DOMAIN }
      ),
      'AccountDeactivated',
      PdsAccountDeactivatedError
    )
  })
})

describe('getHostedSessionPrincipal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setPdsConfig()
  })

  const account = (overrides: Record<string, unknown>) => ({
    account: {
      id: 'account-1',
      email: 'alice@example.com',
      approvedAt: 1,
      disabledAt: null,
      verificationCode: '',
      emailVerified: true,
      ...overrides
    }
  })
  const movedOut = {
    handle: null,
    plcOperation: JSON.stringify({
      services: { atproto_pds: { endpoint: 'https://other.example' } }
    })
  }
  const principal = (database: Database) =>
    getHostedSessionPrincipal(database, { did: DID, domain: DOMAIN })

  it.each([
    ['an active account', {}, {}, 'active'],
    ['a turned-off repo', { status: 'deactivated' }, {}, 'deactivated'],
    [
      'an actor scheduled for deletion',
      {},
      { deletionStatus: 'scheduled' },
      'deactivated'
    ],
    [
      'an unconfirmed account',
      {},
      account({ verificationCode: 'code', emailVerified: false }),
      'deactivated'
    ],
    ['an unapproved account', {}, account({ approvedAt: null }), 'deactivated'],
    ['a takendown repo', { status: 'takendown' }, {}, 'takendown'],
    ['a suspended actor', {}, { suspendedAt: 1 }, 'takendown'],
    ['a disabled account', {}, account({ disabledAt: 1 }), 'takendown']
  ] as const)(
    'returns the repo and status for %s',
    async (_name, repoOverrides, actorOverrides, status) => {
      const repo = makeRepo(repoOverrides as Partial<PdsRepo>)
      await expect(
        principal(makeDatabase({ repo, actor: makeActor(actorOverrides) }))
      ).resolves.toEqual({ repo, status })
    }
  )

  // An owner with no account, an unmerged network owner or a merge whose
  // profile belongs to another account is a broken owner link: no session,
  // not even one that reads its own status.
  it('refuses when the status loader fails closed', async () => {
    const database = makeDatabase({ statusActor: null })
    await expectCode(
      principal(database),
      'AccountDeactivated',
      PdsAccountDeactivatedError
    )
    expect(database.getPdsRepoStatusActor).toHaveBeenCalledTimes(1)
    // A taken-down repo still answers its takedown.
    await expectCode(
      principal(
        makeDatabase({
          repo: makeRepo({ status: 'takendown' }),
          statusActor: null
        })
      ),
      'AccountTakedown',
      PdsAccountTakedownError
    )
    // A deleted repo stays not found, whatever its owner's state.
    await expectCode(
      principal(
        makeDatabase({
          repo: makeRepo({ status: 'deleted' }),
          statusActor: null
        })
      ),
      'AccountNotFound',
      PdsAccountNotFoundError
    )
  })

  it('still throws for a deleted repo, a moved-out account, the PDS off and an unknown status', async () => {
    await expectCode(
      principal(makeDatabase({ repo: makeRepo({ status: 'deleted' }) })),
      'AccountNotFound',
      PdsAccountNotFoundError
    )
    await expectCode(
      principal(
        makeDatabase({
          repo: makeRepo({ status: 'takendown', ...movedOut })
        })
      ),
      'AccountDeactivated',
      PdsAccountDeactivatedError
    )
    await expectCode(
      principal(
        makeDatabase({
          repo: makeRepo({ status: 'suspended-later' as never })
        })
      ),
      'AccountDeactivated',
      PdsAccountDeactivatedError
    )
    // An inactive owner does not turn an unknown status into a known one.
    const unknown = makeDatabase({
      repo: makeRepo({ status: 'suspended-later' as never }),
      actor: makeActor({ deletionStatus: 'scheduled' })
    })
    await expectCode(
      principal(unknown),
      'AccountDeactivated',
      PdsAccountDeactivatedError
    )
    expect(unknown.getActorFromId).not.toHaveBeenCalled()
    expect(unknown.getPdsRepoStatusActor).not.toHaveBeenCalled()
    setPdsConfig(false)
    await expectCode(
      principal(makeDatabase()),
      'AccountNotFound',
      PdsAccountNotFoundError
    )
  })
})
