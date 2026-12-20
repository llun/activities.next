import { JoseKey } from '@atproto/oauth-client-node'

import { getConfig } from '@/lib/config'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import {
  BLUESKY_LEGACY_OAUTH_SCOPE,
  BLUESKY_OAUTH_SCOPE,
  BLUESKY_OPTIONAL_SCOPES,
  type BlueskyOptionalFeature,
  blueskyGrantAllows,
  blueskyGrantCanEditPosts,
  blueskyOAuthClientKind,
  createBlueskyLock,
  createSessionStore,
  deleteStoredBlueskySession,
  describeBlueskyGrant,
  getBlueskyOAuthClient,
  readBlueskyOAuthStateKind,
  readStoredBlueskySession,
  storedSessionAllows,
  writeStoredBlueskySession
} from '@/lib/services/bluesky/client'

vi.mock('@/lib/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/config')>()),
  getConfig: vi.fn()
}))

describe('Bluesky OAuth client', () => {
  const testDb = createTestDatabase()
  const { database } = testDb

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
  })

  afterAll(async () => {
    await database.destroy()
  })

  it('is off without keys', () => {
    vi.mocked(getConfig).mockReturnValue({
      host: 'social.example',
      secretPhase: 'secret'
    } as never)
    expect(getBlueskyOAuthClient(database, 'social.example')).toBeNull()
  })

  it('is a confidential DPoP client that publishes only public keys', async () => {
    const key = await JoseKey.generate(['ES256'], 'key-1')
    vi.mocked(getConfig).mockReturnValue({
      host: 'social.example',
      secretPhase: 'secret',
      bluesky: { oauthPrivateKeys: [key.privateJwk] }
    } as never)

    const client = await getBlueskyOAuthClient(database, 'social.example')!
    expect(client.clientMetadata).toMatchObject({
      client_id: 'https://social.example/api/v1/bluesky/client-metadata.json',
      redirect_uris: ['https://social.example/api/v1/bluesky/callback'],
      jwks_uri: 'https://social.example/api/v1/bluesky/jwks.json',
      token_endpoint_auth_method: 'private_key_jwt',
      dpop_bound_access_tokens: true,
      scope: BLUESKY_LEGACY_OAUTH_SCOPE
    })
    // As the jwks route serializes it.
    const published = JSON.parse(JSON.stringify(client.jwks))
    expect(published.keys).toHaveLength(1)
    expect(published.keys[0]).toMatchObject({ kid: 'key-1', kty: 'EC' })
    expect(published.keys[0]).not.toHaveProperty('d')
  })

  it('serves a second client document that lists only the narrow scopes', async () => {
    const key = await JoseKey.generate(['ES256'], 'key-scoped')
    vi.mocked(getConfig).mockReturnValue({
      host: 'social.example',
      secretPhase: 'secret',
      bluesky: { oauthPrivateKeys: [key.privateJwk] }
    } as never)

    const client = await getBlueskyOAuthClient(
      database,
      'social.example',
      'scoped'
    )!
    expect(client.clientMetadata).toMatchObject({
      client_id:
        'https://social.example/api/v1/bluesky/client-metadata-scoped.json',
      redirect_uris: ['https://social.example/api/v1/bluesky/callback'],
      jwks_uri: 'https://social.example/api/v1/bluesky/jwks.json',
      scope: BLUESKY_OAUTH_SCOPE
    })
  })

  it('caches each client per domain and kind', async () => {
    const key = await JoseKey.generate(['ES256'], 'key-cache')
    vi.mocked(getConfig).mockReturnValue({
      host: 'social.example',
      secretPhase: 'secret',
      bluesky: { oauthPrivateKeys: [key.privateJwk] }
    } as never)

    const legacy = getBlueskyOAuthClient(database, 'social.example')
    const scoped = getBlueskyOAuthClient(database, 'social.example', 'scoped')
    expect(legacy).not.toBe(scoped)
    expect(getBlueskyOAuthClient(database, 'social.example')).toBe(legacy)
    expect(getBlueskyOAuthClient(database, 'social.example', 'scoped')).toBe(
      scoped
    )
  })

  it('stores sessions encrypted and reads them back', async () => {
    vi.mocked(getConfig).mockReturnValue({
      host: 'social.example',
      secretPhase: 'secret'
    } as never)
    await writeStoredBlueskySession(database, 'did:plc:enc', {
      type: 'app_password',
      accessJwt: 'access-token-value',
      refreshJwt: 'refresh-token-value'
    })
    const raw = await database.getBlueskySession({ did: 'did:plc:enc' })
    expect(raw).not.toContain('refresh-token-value')
    expect(await readStoredBlueskySession(database, 'did:plc:enc')).toEqual({
      type: 'app_password',
      accessJwt: 'access-token-value',
      refreshJwt: 'refresh-token-value'
    })
  })

  it('records with each session whether it may rewrite a post', async () => {
    vi.mocked(getConfig).mockReturnValue({
      host: 'social.example',
      secretPhase: 'secret'
    } as never)
    const narrow = BLUESKY_OAUTH_SCOPE.split(' ')
      .filter((token) => token !== 'repo:app.bsky.feed.post?action=update')
      .join(' ')
    const oauth = (scope: string) => ({
      type: 'oauth' as const,
      session: { tokenSet: { scope } } as never
    })
    const canEditPosts = async (did: string) =>
      Boolean(
        (
          await testDb.db
            .selectFrom('bluesky_sessions')
            .select('canEditPosts')
            .where('did', '=', did)
            .executeTakeFirstOrThrow()
        ).canEditPosts
      )

    await writeStoredBlueskySession(database, 'did:plc:can-app', {
      type: 'app_password',
      accessJwt: 'a',
      refreshJwt: 'r'
    })
    await writeStoredBlueskySession(
      database,
      'did:plc:can-scoped',
      oauth(BLUESKY_OAUTH_SCOPE)
    )
    await writeStoredBlueskySession(
      database,
      'did:plc:can-full',
      oauth('atproto transition:generic')
    )
    await writeStoredBlueskySession(database, 'did:plc:cannot', oauth(narrow))
    expect(await canEditPosts('did:plc:can-app')).toBe(true)
    expect(await canEditPosts('did:plc:can-scoped')).toBe(true)
    expect(await canEditPosts('did:plc:can-full')).toBe(true)
    expect(await canEditPosts('did:plc:cannot')).toBe(false)

    // Written again (a refresh) with a grant that now covers it.
    await writeStoredBlueskySession(
      database,
      'did:plc:cannot',
      oauth(BLUESKY_OAUTH_SCOPE)
    )
    expect(await canEditPosts('did:plc:cannot')).toBe(true)

    // Stored before the column: read as unable until first read.
    const unset = (did: string) =>
      testDb.db
        .updateTable('bluesky_sessions')
        .set({ canEditPosts: false })
        .where('did', '=', did)
        .execute()
    await unset('did:plc:can-app')
    await writeStoredBlueskySession(database, 'did:plc:narrow', oauth(narrow))
    await readStoredBlueskySession(database, 'did:plc:can-app')
    await readStoredBlueskySession(database, 'did:plc:narrow')
    expect(await canEditPosts('did:plc:can-app')).toBe(true)
    expect(await canEditPosts('did:plc:narrow')).toBe(false)
  })

  it('deletes a stored session of the asked type', async () => {
    vi.mocked(getConfig).mockReturnValue({
      host: 'social.example',
      secretPhase: 'secret'
    } as never)
    await writeStoredBlueskySession(database, 'did:plc:delete', {
      type: 'app_password',
      accessJwt: 'access-token-value',
      refreshJwt: 'refresh-token-value'
    })

    await deleteStoredBlueskySession(database, 'did:plc:delete', 'app_password')

    expect(
      await readStoredBlueskySession(database, 'did:plc:delete')
    ).toBeNull()
  })

  it('keeps an app_password session when asked to delete an oauth one', async () => {
    vi.mocked(getConfig).mockReturnValue({
      host: 'social.example',
      secretPhase: 'secret'
    } as never)
    await writeStoredBlueskySession(database, 'did:plc:keep-app', {
      type: 'app_password',
      accessJwt: 'access-token-value',
      refreshJwt: 'refresh-token-value'
    })

    await deleteStoredBlueskySession(database, 'did:plc:keep-app', 'oauth')

    expect(
      await readStoredBlueskySession(database, 'did:plc:keep-app')
    ).toEqual({
      type: 'app_password',
      accessJwt: 'access-token-value',
      refreshJwt: 'refresh-token-value'
    })
  })

  it('keeps an oauth session when asked to delete an app_password one', async () => {
    vi.mocked(getConfig).mockReturnValue({
      host: 'social.example',
      secretPhase: 'secret'
    } as never)
    await writeStoredBlueskySession(database, 'did:plc:keep-oauth', {
      type: 'oauth',
      session: { relinked: true } as never
    })

    await deleteStoredBlueskySession(
      database,
      'did:plc:keep-oauth',
      'app_password'
    )

    expect(
      await readStoredBlueskySession(database, 'did:plc:keep-oauth')
    ).toEqual({ type: 'oauth', session: { relinked: true } })
  })

  it('deletes an oauth session only through its own client kind', async () => {
    vi.mocked(getConfig).mockReturnValue({
      host: 'social.example',
      secretPhase: 'secret'
    } as never)
    await writeStoredBlueskySession(database, 'did:plc:kind-scoped', {
      type: 'oauth',
      session: { scoped: true } as never,
      client: 'scoped'
    })
    await writeStoredBlueskySession(database, 'did:plc:kind-legacy', {
      type: 'oauth',
      session: { legacy: true } as never
    })

    await deleteStoredBlueskySession(
      database,
      'did:plc:kind-scoped',
      'oauth',
      'legacy'
    )
    await deleteStoredBlueskySession(
      database,
      'did:plc:kind-legacy',
      'oauth',
      'legacy'
    )

    expect(
      await readStoredBlueskySession(database, 'did:plc:kind-scoped')
    ).toEqual({ type: 'oauth', session: { scoped: true }, client: 'scoped' })
    expect(
      await readStoredBlueskySession(database, 'did:plc:kind-legacy')
    ).toBeNull()
  })

  it('records the scoped client on its sessions and keeps each kind apart', async () => {
    vi.mocked(getConfig).mockReturnValue({
      host: 'social.example',
      secretPhase: 'secret'
    } as never)
    const scoped = createSessionStore(database, 'scoped')
    const legacy = createSessionStore(database, 'legacy')
    const session = { tokenSet: { refresh_token: 'refresh' } }

    await scoped.set('did:plc:scoped', session as never)
    expect(await readStoredBlueskySession(database, 'did:plc:scoped')).toEqual({
      type: 'oauth',
      session,
      client: 'scoped'
    })
    expect(await scoped.get('did:plc:scoped')).toEqual(session)
    // The legacy client neither reads nor deletes the scoped session.
    expect(await legacy.get('did:plc:scoped')).toBeUndefined()
    await legacy.del('did:plc:scoped')
    expect(
      await readStoredBlueskySession(database, 'did:plc:scoped')
    ).not.toBeNull()

    await legacy.set('did:plc:legacy', session as never)
    expect(await readStoredBlueskySession(database, 'did:plc:legacy')).toEqual({
      type: 'oauth',
      session
    })
    expect(await scoped.get('did:plc:legacy')).toBeUndefined()

    await scoped.del('did:plc:scoped')
    expect(
      await readStoredBlueskySession(database, 'did:plc:scoped')
    ).toBeNull()
  })

  it('keeps the moderation sign-in mark when a session is refreshed', async () => {
    vi.mocked(getConfig).mockReturnValue({
      host: 'social.example',
      secretPhase: 'secret'
    } as never)
    const scoped = createSessionStore(database, 'scoped')
    await writeStoredBlueskySession(database, 'did:plc:marked', {
      type: 'oauth',
      session: { tokenSet: { refresh_token: 'old' } } as never,
      client: 'scoped',
      moderationAskedAt: '2026-12-20T10:00:00.000Z'
    })
    await scoped.set('did:plc:marked', {
      tokenSet: { refresh_token: 'new' }
    } as never)
    expect(await readStoredBlueskySession(database, 'did:plc:marked')).toEqual({
      type: 'oauth',
      session: { tokenSet: { refresh_token: 'new' } },
      client: 'scoped',
      moderationAskedAt: '2026-12-20T10:00:00.000Z'
    })
    // A session first stored by a sign-in has no mark until the link is saved.
    await scoped.set('did:plc:unmarked', { tokenSet: {} } as never)
    expect(
      await readStoredBlueskySession(database, 'did:plc:unmarked')
    ).not.toHaveProperty('moderationAskedAt')
  })

  it('reads a session’s client kind, defaulting to legacy', () => {
    expect(
      blueskyOAuthClientKind({ type: 'oauth', session: {} as never })
    ).toBe('legacy')
    expect(
      blueskyOAuthClientKind({
        type: 'oauth',
        session: {} as never,
        client: 'scoped'
      })
    ).toBe('scoped')
    expect(
      blueskyOAuthClientKind({
        type: 'app_password',
        accessJwt: 'a',
        refreshJwt: 'r'
      })
    ).toBe('legacy')
  })

  it('stores pending sign-ins encrypted, with an expiry', async () => {
    const key = await JoseKey.generate(['ES256'], 'key-state')
    vi.mocked(getConfig).mockReturnValue({
      host: 'social.example',
      secretPhase: 'secret',
      bluesky: { oauthPrivateKeys: [key.privateJwk] }
    } as never)
    const client = await getBlueskyOAuthClient(database, 'social.example')!
    const stateStore = (
      client as unknown as {
        stateStore: {
          set(key: string, value: unknown): Promise<void>
          get(key: string): Promise<unknown>
        }
      }
    ).stateStore
    const dpopKey = await JoseKey.generate(['ES256'])
    await stateStore.set('state-key', {
      iss: 'https://auth.example.net',
      dpopKey,
      verifier: 'pkce-verifier-value',
      appState: 'actor-a'
    })

    const raw = await database.getBlueskyOAuthState({ key: 'state-key' })
    expect(raw).not.toBeNull()
    expect(raw).not.toContain('pkce-verifier-value')
    expect(raw).not.toContain('actor-a')
    expect(await stateStore.get('state-key')).toMatchObject({
      verifier: 'pkce-verifier-value',
      appState: 'actor-a'
    })
    // The legacy client's pending sign-in reads as legacy.
    expect(await readBlueskyOAuthStateKind(database, 'state-key')).toBe(
      'legacy'
    )
    // Expires: gone an hour and a bit later.
    expect(
      await database.getBlueskyOAuthState({
        key: 'state-key',
        now: Date.now() + 61 * 60 * 1000
      })
    ).toBeNull()
  })

  it('records the scoped client on its pending sign-ins', async () => {
    const key = await JoseKey.generate(['ES256'], 'key-state-scoped')
    vi.mocked(getConfig).mockReturnValue({
      host: 'social.example',
      secretPhase: 'secret',
      bluesky: { oauthPrivateKeys: [key.privateJwk] }
    } as never)
    const client = await getBlueskyOAuthClient(
      database,
      'social.example',
      'scoped'
    )!
    const stateStore = (
      client as unknown as {
        stateStore: {
          set(key: string, value: unknown): Promise<void>
          get(key: string): Promise<unknown>
        }
      }
    ).stateStore
    await stateStore.set('state-scoped', {
      iss: 'https://auth.example.net',
      dpopKey: await JoseKey.generate(['ES256']),
      verifier: 'pkce-verifier-value',
      appState: 'actor-a'
    })

    expect(await readBlueskyOAuthStateKind(database, 'state-scoped')).toBe(
      'scoped'
    )
    // Only the client that started it can finish it.
    expect(await stateStore.get('state-scoped')).toMatchObject({
      appState: 'actor-a'
    })
    const legacy = (await getBlueskyOAuthClient(
      database,
      'social.example'
    )!) as unknown as { stateStore: { get(key: string): Promise<unknown> } }
    expect(await legacy.stateStore.get('state-scoped')).toBeUndefined()
    // A missing state is legacy; the library then fails it as before.
    expect(await readBlueskyOAuthStateKind(database, 'state-missing')).toBe(
      'legacy'
    )
  })

  it('locks each name on its own', async () => {
    const lock = createBlueskyLock(database)
    let release!: () => void
    const held = lock('refresh:did:plc:a', () => {
      return new Promise<void>((resolve) => {
        release = resolve
      })
    })
    await vi.waitFor(() => expect(release).toBeDefined())
    // Another DID's refresh does not wait for the first.
    expect(await lock('refresh:did:plc:b', async () => 'other')).toBe('other')
    release()
    await held
  })

  it('runs one holder of a lock name at a time', async () => {
    const lock = createBlueskyLock(database)
    const events: string[] = []
    let release!: () => void
    const first = lock('refresh:did:plc:x', async () => {
      events.push('first start')
      await new Promise<void>((resolve) => {
        release = resolve
      })
      events.push('first end')
      return 1
    })
    await vi.waitFor(() => expect(events).toEqual(['first start']))
    const second = lock('refresh:did:plc:x', async () => {
      events.push('second')
      return 2
    })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(events).toEqual(['first start'])
    release()
    expect(await Promise.all([first, second])).toEqual([1, 2])
    expect(events).toEqual(['first start', 'first end', 'second'])
  })
})

describe('Bluesky OAuth scopes', () => {
  const APPVIEW_AUD = 'did:web:api.bsky.app%23bsky_appview'

  it('asks for exactly what the server uses', () => {
    const expected = [
      'atproto',
      ...[
        'app.bsky.feed.post',
        'app.bsky.feed.like',
        'app.bsky.feed.repost',
        'app.bsky.graph.follow'
      ].map((collection) => `repo:${collection}?action=create&action=delete`),
      ...['image/jpeg', 'image/png', 'image/webp'].map(
        (type) => `blob:${type}`
      ),
      ...[
        'app.bsky.actor.getPreferences',
        'app.bsky.actor.getProfile',
        'app.bsky.feed.getPosts',
        'app.bsky.feed.getTimeline',
        'app.bsky.notification.listNotifications',
        'app.bsky.notification.updateSeen'
      ].map((nsid) => `rpc:${nsid}?aud=${APPVIEW_AUD}`),
      // Edits sent to a post's Bluesky copy (putRecord).
      'repo:app.bsky.feed.post?action=update',
      // Who may quote a copy, blocks, mutes and reports.
      'repo:app.bsky.feed.postgate?action=create&action=update&action=delete',
      'repo:app.bsky.graph.block?action=create&action=delete',
      `rpc:app.bsky.graph.muteActor?aud=${APPVIEW_AUD}`,
      `rpc:app.bsky.graph.unmuteActor?aud=${APPVIEW_AUD}`,
      'rpc:com.atproto.moderation.createReport?aud=did:plc:ar7c4by46qjdydhdevvrndac%23atproto_labeler'
    ]
    expect(BLUESKY_OAUTH_SCOPE.split(' ').sort()).toEqual(expected.sort())
  })

  it('asks only for scopes Bluesky reads as permissions', async () => {
    const { RepoPermission, RpcPermission, BlobPermission } =
      await import('@atproto/oauth-scopes')
    for (const token of BLUESKY_OAUTH_SCOPE.split(' ')) {
      if (token === 'atproto') continue
      expect(
        RepoPermission.fromString(token) ??
          RpcPermission.fromString(token) ??
          BlobPermission.fromString(token),
        token
      ).not.toBeNull()
    }
    const report = RpcPermission.fromString(
      BLUESKY_OAUTH_SCOPE.split(' ').find((token) =>
        token.includes('createReport')
      )!
    )
    expect(report?.aud).toBe('did:plc:ar7c4by46qjdydhdevvrndac#atproto_labeler')
  })

  it('tells which grants allow each optional feature', () => {
    const without = (...features: BlueskyOptionalFeature[]) =>
      BLUESKY_OAUTH_SCOPE.split(' ')
        .filter(
          (token) =>
            !features.some((feature) =>
              (BLUESKY_OPTIONAL_SCOPES[feature] as readonly string[]).includes(
                token
              )
            )
        )
        .join(' ')
    for (const feature of Object.keys(
      BLUESKY_OPTIONAL_SCOPES
    ) as BlueskyOptionalFeature[]) {
      expect(blueskyGrantAllows(BLUESKY_OAUTH_SCOPE, feature)).toBe(true)
      expect(blueskyGrantAllows('atproto transition:generic', feature)).toBe(
        true
      )
      // A link made before the feature's scope: narrow, without it.
      expect(describeBlueskyGrant(without(feature))).toBe('narrow')
      expect(blueskyGrantAllows(without(feature), feature)).toBe(false)
      expect(blueskyGrantAllows(undefined, feature)).toBe(false)
    }
    // Muting needs both of its methods.
    const halfMute = BLUESKY_OAUTH_SCOPE.split(' ')
      .filter((token) => !token.includes('unmuteActor'))
      .join(' ')
    expect(blueskyGrantAllows(halfMute, 'mutes')).toBe(false)
    expect(blueskyGrantAllows(halfMute, 'blocks')).toBe(true)
    expect(
      storedSessionAllows(
        { type: 'app_password', accessJwt: 'a', refreshJwt: 'r' },
        'reports'
      )
    ).toBe(true)
    expect(
      storedSessionAllows(
        {
          type: 'oauth',
          session: { tokenSet: { scope: without('blocks') } } as never
        },
        'blocks'
      )
    ).toBe(false)
  })

  it('tells which grants may rewrite a post', () => {
    const withoutUpdate = BLUESKY_OAUTH_SCOPE.split(' ')
      .filter((token) => token !== 'repo:app.bsky.feed.post?action=update')
      .join(' ')
    expect(blueskyGrantCanEditPosts(BLUESKY_OAUTH_SCOPE)).toBe(true)
    expect(blueskyGrantCanEditPosts('atproto transition:generic')).toBe(true)
    // A link made before the update scope was asked for: still narrow, but
    // it can't rewrite a post.
    expect(describeBlueskyGrant(withoutUpdate)).toBe('narrow')
    expect(blueskyGrantCanEditPosts(withoutUpdate)).toBe(false)
    expect(
      blueskyGrantCanEditPosts('atproto repo:app.bsky.feed.post?action=update')
    ).toBe(false)
    expect(blueskyGrantCanEditPosts(undefined)).toBe(false)
  })

  it('describes a grant as narrow, full or insufficient', () => {
    expect(describeBlueskyGrant(BLUESKY_OAUTH_SCOPE)).toBe('narrow')
    expect(
      describeBlueskyGrant(BLUESKY_OAUTH_SCOPE.split(' ').reverse().join(' '))
    ).toBe('narrow')
    expect(describeBlueskyGrant('atproto transition:generic')).toBe('full')
    expect(describeBlueskyGrant('atproto')).toBe('insufficient')
    expect(describeBlueskyGrant('transition:generic')).toBe('insufficient')
    expect(describeBlueskyGrant(undefined)).toBe('insufficient')
  })
})
