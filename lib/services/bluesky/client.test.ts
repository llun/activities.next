import { JoseKey } from '@atproto/oauth-client-node'

import { getConfig } from '@/lib/config'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import {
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
  readStoredBlueskySession,
  storedSessionAllows,
  writeStoredBlueskySession
} from '@/lib/services/bluesky/client'
import { encrypt } from '@/lib/utils/crypto'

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
      // The name it had beside the old full-access client: links are bound
      // to it.
      client_id:
        'https://social.example/api/v1/bluesky/client-metadata-scoped.json',
      redirect_uris: ['https://social.example/api/v1/bluesky/callback'],
      jwks_uri: 'https://social.example/api/v1/bluesky/jwks.json',
      token_endpoint_auth_method: 'private_key_jwt',
      dpop_bound_access_tokens: true,
      // Only the narrow set: never full access.
      scope: BLUESKY_OAUTH_SCOPE
    })
    expect(client.clientMetadata.scope).not.toContain('transition:generic')
    // As the jwks route serializes it.
    const published = JSON.parse(JSON.stringify(client.jwks))
    expect(published.keys).toHaveLength(1)
    expect(published.keys[0]).toMatchObject({ kid: 'key-1', kty: 'EC' })
    expect(published.keys[0]).not.toHaveProperty('d')
  })

  it('caches one client per domain', async () => {
    const key = await JoseKey.generate(['ES256'], 'key-cache')
    vi.mocked(getConfig).mockReturnValue({
      host: 'social.example',
      secretPhase: 'secret',
      bluesky: { oauthPrivateKeys: [key.privateJwk] }
    } as never)

    const client = getBlueskyOAuthClient(database, 'social.example')
    expect(getBlueskyOAuthClient(database, 'Social.Example')).toBe(client)
    expect(getBlueskyOAuthClient(database, 'other.example')).not.toBe(client)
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
      client: 'scoped' as const,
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
    // A session of the old full-access client cannot be used here at all.
    await writeStoredBlueskySession(database, 'did:plc:can-full', {
      type: 'oauth',
      session: { tokenSet: { scope: 'atproto transition:generic' } } as never
    })
    await writeStoredBlueskySession(database, 'did:plc:cannot', oauth(narrow))
    expect(await canEditPosts('did:plc:can-app')).toBe(true)
    expect(await canEditPosts('did:plc:can-scoped')).toBe(true)
    expect(await canEditPosts('did:plc:can-full')).toBe(false)
    expect(await canEditPosts('did:plc:cannot')).toBe(false)

    // Written again (a refresh) with a grant that now covers it.
    await writeStoredBlueskySession(
      database,
      'did:plc:cannot',
      oauth(BLUESKY_OAUTH_SCOPE)
    )
    expect(await canEditPosts('did:plc:cannot')).toBe(true)

    // An old full-access session was stored as able to edit; its first read
    // records that it no longer is.
    await testDb.db
      .updateTable('bluesky_sessions')
      .set({ canEditPosts: true })
      .where('did', '=', 'did:plc:can-full')
      .execute()
    await readStoredBlueskySession(database, 'did:plc:can-full')
    expect(await canEditPosts('did:plc:can-full')).toBe(false)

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

  it('records the client on its sessions and leaves an old full-access session alone', async () => {
    vi.mocked(getConfig).mockReturnValue({
      host: 'social.example',
      secretPhase: 'secret'
    } as never)
    const store = createSessionStore(database)
    const session = { tokenSet: { refresh_token: 'refresh' } }

    await store.set('did:plc:scoped', session as never)
    expect(await readStoredBlueskySession(database, 'did:plc:scoped')).toEqual({
      type: 'oauth',
      session,
      client: 'scoped'
    })
    expect(await store.get('did:plc:scoped')).toEqual(session)

    // A session the old full-access client stored is neither read (so never
    // refreshed or revoked) nor deleted by the library.
    await writeStoredBlueskySession(database, 'did:plc:legacy', {
      type: 'oauth',
      session: session as never
    })
    expect(await store.get('did:plc:legacy')).toBeUndefined()
    await store.del('did:plc:legacy')
    expect(
      await readStoredBlueskySession(database, 'did:plc:legacy')
    ).not.toBeNull()

    await store.del('did:plc:scoped')
    expect(
      await readStoredBlueskySession(database, 'did:plc:scoped')
    ).toBeNull()
  })

  it('keeps the moderation sign-in mark when a session is refreshed', async () => {
    vi.mocked(getConfig).mockReturnValue({
      host: 'social.example',
      secretPhase: 'secret'
    } as never)
    const scoped = createSessionStore(database)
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
    // Expires: gone an hour and a bit later.
    expect(
      await database.getBlueskyOAuthState({
        key: 'state-key',
        now: Date.now() + 61 * 60 * 1000
      })
    ).toBeNull()
  })

  it('refuses a pending sign-in the old full-access client started', async () => {
    const key = await JoseKey.generate(['ES256'], 'key-state-legacy')
    vi.mocked(getConfig).mockReturnValue({
      host: 'social.example',
      secretPhase: 'secret',
      bluesky: { oauthPrivateKeys: [key.privateJwk] }
    } as never)
    const client = (await getBlueskyOAuthClient(
      database,
      'social.example'
    )!) as unknown as {
      stateStore: {
        set(key: string, value: unknown): Promise<void>
        get(key: string): Promise<unknown>
      }
    }
    // Its code is bound to the old client_id, so it cannot finish here.
    await database.setBlueskyOAuthState({
      key: 'state-legacy',
      state: encrypt(JSON.stringify({ appState: 'actor-a' })),
      expiresAt: Date.now() + 60_000
    })
    expect(await client.stateStore.get('state-legacy')).toBeUndefined()
    // One this client started finishes.
    await client.stateStore.set('state-scoped', {
      iss: 'https://auth.example.net',
      dpopKey: await JoseKey.generate(['ES256']),
      verifier: 'pkce-verifier-value',
      appState: 'actor-a'
    })
    expect(await client.stateStore.get('state-scoped')).toMatchObject({
      appState: 'actor-a'
    })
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
      // Full access is no longer a grant this server uses.
      expect(blueskyGrantAllows('atproto transition:generic', feature)).toBe(
        false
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
          client: 'scoped',
          session: { tokenSet: { scope: without('blocks') } } as never
        },
        'blocks'
      )
    ).toBe(false)
    expect(
      storedSessionAllows(
        {
          type: 'oauth',
          client: 'scoped',
          session: { tokenSet: { scope: BLUESKY_OAUTH_SCOPE } } as never
        },
        'blocks'
      )
    ).toBe(true)
    // A session of the old full-access client allows nothing here.
    expect(
      storedSessionAllows(
        {
          type: 'oauth',
          session: { tokenSet: { scope: BLUESKY_OAUTH_SCOPE } } as never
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
    expect(blueskyGrantCanEditPosts('atproto transition:generic')).toBe(false)
    // A link made before the update scope was asked for: still narrow, but
    // it can't rewrite a post.
    expect(describeBlueskyGrant(withoutUpdate)).toBe('narrow')
    expect(blueskyGrantCanEditPosts(withoutUpdate)).toBe(false)
    expect(
      blueskyGrantCanEditPosts('atproto repo:app.bsky.feed.post?action=update')
    ).toBe(false)
    expect(blueskyGrantCanEditPosts(undefined)).toBe(false)
  })

  it('describes a grant as narrow or insufficient', () => {
    expect(describeBlueskyGrant(BLUESKY_OAUTH_SCOPE)).toBe('narrow')
    expect(
      describeBlueskyGrant(BLUESKY_OAUTH_SCOPE.split(' ').reverse().join(' '))
    ).toBe('narrow')
    expect(describeBlueskyGrant('atproto transition:generic')).toBe(
      'insufficient'
    )
    expect(describeBlueskyGrant('atproto')).toBe('insufficient')
    expect(describeBlueskyGrant('transition:generic')).toBe('insufficient')
    expect(describeBlueskyGrant(undefined)).toBe('insufficient')
  })
})
