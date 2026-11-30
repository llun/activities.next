import type { Database } from '@/lib/database/types'

import {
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
  'com.atproto.sync.getBlob'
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
  ['GET', 'com.atproto.identity.resolveHandle', 'authed-read'],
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

  it('has a handler for every entry', () => {
    expect(PDS_XRPC_DISPATCH.filter((entry) => !entry.handler)).toEqual([])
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
    const pdsDomain = { domain: 'run.example' }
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

  it('answers null for a malformed NSID, even under a proxy prefix', () => {
    expect(getPdsXrpcDispatchEntry('GET', 'app.bsky.')).toBeNull()
    expect(getPdsXrpcDispatchEntry('POST', 'chat.bsky')).toBeNull()
  })
})
