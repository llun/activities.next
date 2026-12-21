import type { Database } from '@/lib/database/types'

import {
  PDS_SPACE_METHODS,
  PDS_XRPC_DISPATCH,
  PDS_XRPC_PROXY_NSID_PREFIXES,
  type PdsXrpcCategory,
  type PdsXrpcHttpMethod,
  getPdsXrpcDispatchEntry,
  isPdsXrpcCategoryEnabled
} from './dispatch'
import { handleServiceProxy } from './serviceProxy'

const PUBLIC_READ_NSIDS = [
  'com.atproto.server.describeServer',
  'com.atproto.repo.describeRepo',
  'com.atproto.repo.getRecord',
  'com.atproto.repo.listRecords',
  'com.atproto.sync.getRepo',
  'com.atproto.sync.getRecord',
  'com.atproto.sync.getBlocks',
  'com.atproto.sync.getLatestCommit',
  'com.atproto.sync.getRepoStatus',
  'com.atproto.sync.listRepos',
  'com.atproto.sync.listBlobs',
  'com.atproto.sync.getBlob',
  'com.atproto.identity.resolveHandle'
]

const SESSION_METHODS: Array<[PdsXrpcHttpMethod, string]> = [
  ['POST', 'com.atproto.server.createSession'],
  ['POST', 'com.atproto.server.refreshSession'],
  ['GET', 'com.atproto.server.getSession'],
  ['POST', 'com.atproto.server.deleteSession'],
  ['GET', 'com.atproto.server.listAppPasswords'],
  ['POST', 'com.atproto.server.revokeAppPassword'],
  ['POST', 'com.atproto.server.createAppPassword']
]

const SERVED_METHODS: Array<[PdsXrpcHttpMethod, string, PdsXrpcCategory]> = [
  ['GET', 'com.atproto.server.getServiceAuth', 'session'],
  ['GET', 'com.atproto.server.checkAccountStatus', 'session'],
  ['POST', 'com.atproto.server.createAccount', 'session'],
  ['POST', 'com.atproto.server.deactivateAccount', 'session'],
  ['POST', 'com.atproto.identity.updateHandle', 'session'],
  ['GET', 'com.atproto.identity.getRecommendedDidCredentials', 'session'],
  ['GET', 'app.bsky.actor.getPreferences', 'authed-read'],
  ['POST', 'app.bsky.actor.putPreferences', 'authed-read'],
  ['POST', 'com.atproto.moderation.createReport', 'proxy'],
  ['POST', 'com.atproto.repo.createRecord', 'write'],
  ['POST', 'com.atproto.repo.putRecord', 'write'],
  ['POST', 'com.atproto.repo.deleteRecord', 'write'],
  ['POST', 'com.atproto.repo.applyWrites', 'write'],
  ['POST', 'com.atproto.repo.uploadBlob', 'write']
]

describe('PDS XRPC dispatch table', () => {
  it('resolves every public read to public-read with a handler', () => {
    for (const nsid of PUBLIC_READ_NSIDS) {
      const entry = getPdsXrpcDispatchEntry('GET', nsid)
      expect(entry?.category).toBe('public-read')
      expect(entry?.handler).not.toBeNull()
    }
  })

  it('resolves every sign-in method to session with a handler', () => {
    for (const [method, nsid] of SESSION_METHODS) {
      const entry = getPdsXrpcDispatchEntry(method, nsid)
      expect(entry?.category).toBe('session')
      expect(entry?.handler).not.toBeNull()
    }
  })

  it('resolves the account, preference, report and write methods to their category with a handler', () => {
    for (const [method, nsid, category] of SERVED_METHODS) {
      const entry = getPdsXrpcDispatchEntry(method, nsid)
      expect(entry?.method).toBe(method)
      expect(entry?.category).toBe(category)
      expect(entry?.handler).not.toBeNull()
    }
  })

  it('has a handler for every entry but the Spaces reads', () => {
    expect(
      PDS_XRPC_DISPATCH.filter(
        (entry) => !entry.handler && entry.category !== 'space'
      )
    ).toEqual([])
  })

  it('lists every stage-1 Spaces method under space with its handler', () => {
    expect(PDS_SPACE_METHODS).toHaveLength(17)
    // Management and writes are served; the reads answer 501 for now.
    expect(
      PDS_SPACE_METHODS.filter(([, , handler]) => handler).map(([, nsid]) =>
        nsid.split('.').pop()
      )
    ).toEqual([
      'createSpace',
      'updateSpace',
      'deleteSpace',
      'getSpace',
      'listSpaces',
      'createRecord',
      'putRecord',
      'deleteRecord',
      'applyWrites',
      'clearRecords'
    ])
    for (const [method, nsid, handler] of PDS_SPACE_METHODS) {
      const entry = getPdsXrpcDispatchEntry(method, nsid)
      expect(entry).toMatchObject({ method, nsid, category: 'space' })
      expect(entry?.handler).toBe(handler)
      // A query is never answered on POST, nor a procedure on GET.
      expect(
        getPdsXrpcDispatchEntry(method === 'GET' ? 'POST' : 'GET', nsid)
      ).toBeNull()
    }
    expect(
      PDS_XRPC_DISPATCH.filter((entry) => entry.category === 'space').length
    ).toBe(PDS_SPACE_METHODS.length)
  })

  it('leaves the Spaces methods stage 1 does not serve without an entry', () => {
    for (const nsid of [
      'com.atproto.space.getDelegationToken',
      'com.atproto.space.authorizeSpaceSync',
      'com.atproto.space.listWriters',
      'com.atproto.space.removeWriter',
      'com.atproto.space.notifyRepoUpdate',
      'com.atproto.space.notifySpaceUpdate',
      'com.atproto.space.notifyCredentialsRevoked',
      'com.atproto.space.exportSpaceMeta',
      'com.atproto.space.importSpaceMeta',
      'com.atproto.space.importRepo',
      'com.atproto.space.confirmRegistration',
      'com.atproto.memberspace.putMembers',
      'com.atproto.memberspace.listMembers'
    ]) {
      expect(getPdsXrpcDispatchEntry('GET', nsid)).toBeNull()
      expect(getPdsXrpcDispatchEntry('POST', nsid)).toBeNull()
    }
  })

  it('has no duplicate method and NSID entries', () => {
    const keys = PDS_XRPC_DISPATCH.map(
      (entry) => `${entry.method} ${entry.nsid}`
    )
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('answers null for an unknown method', () => {
    expect(
      getPdsXrpcDispatchEntry('GET', 'com.example.unknownMethod')
    ).toBeNull()
    expect(
      getPdsXrpcDispatchEntry('POST', 'com.example.unknownMethod')
    ).toBeNull()
  })

  it('answers null for a listed method on the other HTTP method', () => {
    expect(
      getPdsXrpcDispatchEntry('POST', 'com.atproto.server.describeServer')
    ).toBeNull()
    expect(
      getPdsXrpcDispatchEntry('GET', 'com.atproto.server.createSession')
    ).toBeNull()
  })

  it('answers null for a locally owned NSID on the other HTTP method instead of the proxy', () => {
    expect(
      getPdsXrpcDispatchEntry('POST', 'app.bsky.actor.getPreferences')
    ).toBeNull()
    expect(
      getPdsXrpcDispatchEntry('GET', 'app.bsky.actor.putPreferences')
    ).toBeNull()
  })

  it('routes app.bsky.* and chat.bsky.* to the proxy handler', () => {
    for (const prefix of PDS_XRPC_PROXY_NSID_PREFIXES) {
      for (const method of ['GET', 'POST'] as const) {
        const entry = getPdsXrpcDispatchEntry(
          method,
          `${prefix}feed.getTimeline`
        )
        expect(entry?.category).toBe('proxy')
        expect(entry?.handler).toBe(handleServiceProxy)
      }
    }
  })

  it('routes the moderation inbox to the proxy handler and leaves the rest of tools.ozone unanswered', () => {
    for (const [method, nsid] of [
      ['GET', 'tools.ozone.inbox.listReports'],
      ['POST', 'tools.ozone.inbox.appealActionedSubject']
    ] as const) {
      const entry = getPdsXrpcDispatchEntry(method, nsid)
      expect(entry?.category).toBe('proxy')
      expect(entry?.handler).toBe(handleServiceProxy)
    }
    for (const nsid of [
      'tools.ozone.moderation.emitEvent',
      'tools.ozone.team.listMembers',
      'tools.ozone.inboxes.listReports'
    ]) {
      expect(getPdsXrpcDispatchEntry('GET', nsid)).toBeNull()
      expect(getPdsXrpcDispatchEntry('POST', nsid)).toBeNull()
    }
  })

  it('prefers an exact entry over the proxy namespace', () => {
    expect(
      getPdsXrpcDispatchEntry('GET', 'app.bsky.actor.getPreferences')?.category
    ).toBe('authed-read')
    expect(
      getPdsXrpcDispatchEntry('POST', 'app.bsky.actor.putPreferences')?.category
    ).toBe('authed-read')
  })

  it('enables public reads always and other categories only while the domain switch is on', async () => {
    const publicRead = getPdsXrpcDispatchEntry(
      'GET',
      'com.atproto.server.describeServer'
    )!
    const session = getPdsXrpcDispatchEntry(
      'POST',
      'com.atproto.server.createSession'
    )!
    const original = process.env.ACTIVITIES_BLUESKY_PDS
    process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
      'run.example': {
        enabled: true,
        hostname: 'pds.run.example',
        clientSignIn: false
      }
    })
    const rowSays = (blueskyClientSignIn: boolean | null) =>
      ({
        getServedDomain: vi
          .fn()
          .mockResolvedValue({ status: 'on', blueskyClientSignIn })
      }) as unknown as Database
    const pdsDomain = {
      domain: 'run.example',
      oauth: false,
      spaces: { enabled: false, allowDids: [] }
    }
    try {
      expect(
        await isPdsXrpcCategoryEnabled(publicRead, pdsDomain, () => null)
      ).toBe(true)
      expect(
        await isPdsXrpcCategoryEnabled(session, pdsDomain, () => null)
      ).toBe(false)
      expect(
        await isPdsXrpcCategoryEnabled(session, pdsDomain, () => rowSays(null))
      ).toBe(false)
      expect(
        await isPdsXrpcCategoryEnabled(session, pdsDomain, () => rowSays(true))
      ).toBe(true)
    } finally {
      if (original === undefined) delete process.env.ACTIVITIES_BLUESKY_PDS
      else process.env.ACTIVITIES_BLUESKY_PDS = original
    }
  })

  it('enables the Spaces methods only with the spaces, oauth and client sign-in switches all on', async () => {
    const space = getPdsXrpcDispatchEntry(
      'POST',
      'com.atproto.space.createSpace'
    )!
    const original = process.env.ACTIVITIES_BLUESKY_PDS
    process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
      'run.example': {
        enabled: true,
        hostname: 'pds.run.example',
        clientSignIn: false,
        oauth: true,
        spaces: { enabled: true, allowDids: ['did:plc:abc'] }
      }
    })
    const getServedDomain = vi.fn()
    const rowSays = (blueskyClientSignIn: boolean | null) => {
      getServedDomain.mockResolvedValue({ status: 'on', blueskyClientSignIn })
      return { getServedDomain } as unknown as Database
    }
    const on = { enabled: true, allowDids: ['did:plc:abc'] }
    const off = { enabled: false, allowDids: ['did:plc:abc'] }
    try {
      expect(
        await isPdsXrpcCategoryEnabled(
          space,
          { domain: 'run.example', oauth: true, spaces: on },
          () => rowSays(true)
        )
      ).toBe(true)
      // Client sign-in off.
      expect(
        await isPdsXrpcCategoryEnabled(
          space,
          { domain: 'run.example', oauth: true, spaces: on },
          () => rowSays(false)
        )
      ).toBe(false)
      getServedDomain.mockClear()
      // The switch off, or OAuth off: refused before the database is read.
      expect(
        await isPdsXrpcCategoryEnabled(
          space,
          { domain: 'run.example', oauth: true, spaces: off },
          () => rowSays(true)
        )
      ).toBe(false)
      expect(
        await isPdsXrpcCategoryEnabled(
          space,
          { domain: 'run.example', oauth: false, spaces: on },
          () => rowSays(true)
        )
      ).toBe(false)
      expect(getServedDomain).not.toHaveBeenCalled()
    } finally {
      if (original === undefined) delete process.env.ACTIVITIES_BLUESKY_PDS
      else process.env.ACTIVITIES_BLUESKY_PDS = original
    }
  })

  it('answers null for a malformed NSID, even under a proxy prefix', () => {
    expect(getPdsXrpcDispatchEntry('GET', 'app.bsky.')).toBeNull()
    expect(getPdsXrpcDispatchEntry('POST', 'chat.bsky')).toBeNull()
  })
})
