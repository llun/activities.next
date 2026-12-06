import {
  PdsPermissionSetError,
  resolvePdsPermissionSet
} from './permissionSets'
import {
  PdsScopePermissions,
  buildPdsOAuthTokenScope,
  findUnsupportedPdsOAuthScope
} from './scopes'

vi.mock('./permissionSets', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./permissionSets')>()),
  resolvePdsPermissionSet: vi.fn()
}))

const CHAT = 'did:web:api.bsky.chat#bsky_chat'

describe('findUnsupportedPdsOAuthScope', () => {
  it('accepts the transition scopes and every granular kind but space:', () => {
    expect(
      findUnsupportedPdsOAuthScope([
        'atproto',
        'transition:generic',
        'transition:chat.bsky',
        'transition:email',
        'repo:app.bsky.feed.post?action=create',
        'rpc:app.bsky.feed.getTimeline?aud=*',
        'blob:image/*',
        'account:email',
        'identity:handle',
        'include:app.example.authBasic'
      ])
    ).toBeNull()
    expect(findUnsupportedPdsOAuthScope(['space:com.example.forum'])).toContain(
      'spaces'
    )
    expect(findUnsupportedPdsOAuthScope(['files:all'])).toContain('Unknown')
  })
})

describe('buildPdsOAuthTokenScope', () => {
  beforeEach(() => {
    vi.mocked(resolvePdsPermissionSet).mockReset()
  })

  it('expands a set to the permissions under its own authority', async () => {
    vi.mocked(resolvePdsPermissionSet).mockResolvedValue({
      type: 'permission-set',
      permissions: [
        {
          type: 'permission',
          resource: 'repo',
          collection: ['app.example.post']
        },
        // Outside the set's authority: dropped, never granted.
        {
          type: 'permission',
          resource: 'repo',
          collection: ['app.example.note', 'app.bsky.feed.post']
        },
        {
          type: 'permission',
          resource: 'rpc',
          lxm: ['app.example.getThings'],
          inheritAud: true
        }
      ]
    })
    const scope = await buildPdsOAuthTokenScope(
      'atproto include:app.example.authBasic?aud=did:web:app.example%23svc blob:image/* blob:image/*'
    )
    expect(scope.split(' ')).toEqual([
      'atproto',
      'repo:app.example.post',
      'rpc:app.example.getThings?aud=did:web:app.example%23svc',
      'blob:image/*'
    ])
  })

  it('leaves a scope without sets as it is and needs no lookup', async () => {
    await expect(
      buildPdsOAuthTokenScope('atproto transition:generic')
    ).resolves.toBe('atproto transition:generic')
    expect(resolvePdsPermissionSet).not.toHaveBeenCalled()
  })

  it('never grants a space permission', async () => {
    await expect(
      buildPdsOAuthTokenScope('atproto space:com.example.forum')
    ).resolves.toBe('atproto')
  })

  it('fails when a set cannot be loaded', async () => {
    vi.mocked(resolvePdsPermissionSet).mockRejectedValue(
      new PdsPermissionSetError('app.example.authBasic')
    )
    await expect(
      buildPdsOAuthTokenScope('atproto include:app.example.authBasic')
    ).rejects.toBeInstanceOf(PdsPermissionSetError)
  })
})

describe('PdsScopePermissions', () => {
  it('reaches chat with transition:chat.bsky only on top of generic', () => {
    const chat = { aud: CHAT, lxm: 'chat.bsky.convo.getLog' }
    expect(
      new PdsScopePermissions(
        'atproto transition:generic transition:chat.bsky'
      ).allowsRpc(chat)
    ).toBe(true)
    expect(
      new PdsScopePermissions('atproto transition:chat.bsky').allowsRpc(chat)
    ).toBe(false)
    expect(
      new PdsScopePermissions('atproto transition:generic').allowsRpc(chat)
    ).toBe(false)
    expect(
      new PdsScopePermissions(
        `atproto rpc:chat.bsky.convo.getLog?aud=${encodeURIComponent(CHAT)}`
      ).allowsRpc(chat)
    ).toBe(true)
  })

  it('keeps generic access for everything but chat', () => {
    const permissions = new PdsScopePermissions('atproto transition:generic')
    expect(
      permissions.allowsRepo({ action: 'delete', collection: 'app.x.y' })
    ).toBe(true)
    expect(permissions.allowsBlob({ mime: 'video/mp4' })).toBe(true)
    expect(permissions.allowsAccount({ attr: 'email', action: 'read' })).toBe(
      false
    )
  })
})
