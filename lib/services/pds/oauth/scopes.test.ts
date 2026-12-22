import type { SpaceTarget } from '@atproto/oauth-scopes'

import {
  PdsPermissionSetError,
  PdsSpaceTypeError,
  resolvePdsPermissionSet,
  resolvePdsSpaceType
} from './permissionSets'
import {
  PdsScopePermissions,
  PdsUnsupportedScopeError,
  buildPdsOAuthGrant,
  buildPdsOAuthTokenScope,
  findUnsupportedPdsOAuthScope,
  getPdsOAuthSpaceAuthorities,
  isPdsSpacePermission,
  resolvePdsOAuthTokenScope,
  withoutPdsSpacePermissions
} from './scopes'

vi.mock('./permissionSets', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./permissionSets')>()),
  resolvePdsPermissionSet: vi.fn(),
  resolvePdsSpaceType: vi.fn()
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

  it('accepts space: only where the domain serves Spaces, and only well formed', () => {
    const spaces = { spaces: true }
    expect(
      findUnsupportedPdsOAuthScope(
        [
          'atproto',
          'space:com.example.forum',
          'space:com.example.forum?manage=create&manage=delete',
          'space:*?action=read'
        ],
        spaces
      )
    ).toBeNull()
    expect(
      findUnsupportedPdsOAuthScope(['space:com.example.forum'], {
        spaces: false
      })
    ).toContain('spaces')
    expect(
      findUnsupportedPdsOAuthScope(['space:not an nsid'], spaces)
    ).toContain('Unknown')
    expect(
      findUnsupportedPdsOAuthScope(
        ['space:com.example.forum?action=publish'],
        spaces
      )
    ).toContain('Unknown')
  })

  it('counts permission sets in every spelling', () => {
    expect(
      findUnsupportedPdsOAuthScope([
        'atproto',
        ...Array.from(
          { length: 11 },
          (_, i) => `include?nsid=app.example.s${i}`
        )
      ])
    ).toBe('At most 10 permission sets may be included')
  })

  it('treats the query spelling of space: as a space permission', () => {
    const query = 'space?spaceType=com.example.forum'
    expect(isPdsSpacePermission(query)).toBe(true)
    expect(isPdsSpacePermission('space:com.example.forum')).toBe(true)
    expect(isPdsSpacePermission('space?not-a-permission')).toBe(true)
    expect(isPdsSpacePermission('repo:app.bsky.feed.post')).toBe(false)
    expect(isPdsSpacePermission('spaces:com.example.forum')).toBe(false)
    expect(findUnsupportedPdsOAuthScope(['atproto', query])).toBe(
      'Permissioned spaces are not supported'
    )
    expect(
      findUnsupportedPdsOAuthScope(['atproto', `${query}&authority=*`], {
        spaces: true
      })
    ).toBeNull()
  })

  it('accepts the spaces of the account, of any authority and of ten named ones', () => {
    const unsupported = (authorities: string[], spaces = true) =>
      findUnsupportedPdsOAuthScope(
        [
          'atproto',
          ...authorities.map(
            (authority) => `space:com.example.forum?authority=${authority}`
          )
        ],
        { spaces }
      )
    const named = (count: number) =>
      Array.from({ length: count }, (_, i) => `did:plc:authority${i}`)
    expect(unsupported(['self', '*', ...named(10), ...named(10)])).toBeNull()
    expect(unsupported(named(11))).toBe(
      'Spaces of at most 10 authorities may be granted'
    )
    expect(unsupported(['did:plc:someoneelse'], false)).toBe(
      'Permissioned spaces are not supported'
    )
  })

  it('accepts an authority DID of 512 characters and no longer', () => {
    const ask = (length: number) =>
      findUnsupportedPdsOAuthScope(
        [`space:com.example.forum?authority=${'did:web:'.padEnd(length, 'a')}`],
        { spaces: true }
      )
    expect(ask(512)).toBeNull()
    expect(ask(513)).toBe('The DID of a space authority is too long')
  })

  it('accepts at most ten space types', () => {
    const types = (count: number) =>
      Array.from({ length: count }, (_, i) => `space:com.example.type${i}`)
    const spaces = { spaces: true }
    expect(
      findUnsupportedPdsOAuthScope(['atproto', ...types(10), 'space:*'], spaces)
    ).toBeNull()
    expect(
      findUnsupportedPdsOAuthScope(['atproto', ...types(11)], spaces)
    ).toBe('At most 10 space types may be granted')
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

  it('never grants a space permission in its query spelling', async () => {
    await expect(
      buildPdsOAuthTokenScope('atproto space?spaceType=com.example.forum')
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

describe('buildPdsOAuthGrant with Spaces', () => {
  const spaces = { spaces: true }

  beforeEach(() => {
    vi.mocked(resolvePdsPermissionSet).mockReset()
    vi.mocked(resolvePdsSpaceType).mockReset()
  })

  it('gives a bare space: the collections its type declares, and its title', async () => {
    vi.mocked(resolvePdsSpaceType).mockResolvedValue({
      type: 'space',
      title: ' Book\u202Emarks ',
      collections: ['com.example.bookmark', 'com.example.tag']
    })
    const grant = await buildPdsOAuthGrant(
      'atproto space:com.example.bookmarks',
      spaces
    )
    expect(grant.scope.split(' ')).toEqual([
      'atproto',
      'space:com.example.bookmarks?collection=com.example.bookmark&collection=com.example.tag'
    ])
    // Cleaned as an app name is: no direction-changing characters.
    expect(grant.spaceTitles).toEqual({ 'com.example.bookmarks': 'Bookmarks' })
    expect(resolvePdsSpaceType).toHaveBeenCalledWith('com.example.bookmarks')
  })

  it('keeps authority=self for the code exchange to resolve', async () => {
    vi.mocked(resolvePdsSpaceType).mockResolvedValue({
      type: 'space',
      collections: ['com.example.bookmark']
    })
    const { scope } = await buildPdsOAuthGrant(
      'atproto space:com.example.bookmarks?authority=self',
      spaces
    )
    expect(scope).toBe(
      'atproto space:com.example.bookmarks?collection=com.example.bookmark'
    )
  })

  it('stores every space permission in its space: spelling', async () => {
    vi.mocked(resolvePdsSpaceType).mockResolvedValue({
      type: 'space',
      collections: ['com.example.bookmark']
    })
    const { scope } = await buildPdsOAuthGrant(
      'atproto space?spaceType=com.example.bookmarks space?spaceType=com.example.notes&collection=com.example.note space?spaceType=*&action=read',
      spaces
    )
    expect(scope.split(' ')).toEqual([
      'atproto',
      'space:com.example.bookmarks?collection=com.example.bookmark',
      'space:com.example.notes?collection=com.example.note',
      'space:*?action=read'
    ])
  })

  it('refuses a bare space: whose type cannot be loaded', async () => {
    vi.mocked(resolvePdsSpaceType).mockRejectedValue(
      new PdsSpaceTypeError('com.example.bookmarks')
    )
    await expect(
      buildPdsOAuthGrant('atproto space:com.example.bookmarks', spaces)
    ).rejects.toBeInstanceOf(PdsSpaceTypeError)
  })

  it('needs no type for a space: that names its collections, and names it by NSID when the type is missing', async () => {
    vi.mocked(resolvePdsSpaceType).mockRejectedValue(
      new PdsSpaceTypeError('com.example.bookmarks')
    )
    const grant = await buildPdsOAuthGrant(
      'atproto space:com.example.bookmarks?collection=com.example.bookmark',
      spaces
    )
    expect(grant).toEqual({
      scope:
        'atproto space:com.example.bookmarks?collection=com.example.bookmark',
      spaceTitles: {}
    })
  })

  it('leaves a type with no collections bare, and space:* unlooked-up', async () => {
    vi.mocked(resolvePdsSpaceType).mockResolvedValue({
      type: 'space',
      title: '',
      collections: []
    })
    const grant = await buildPdsOAuthGrant(
      'atproto space:com.example.empty space:*?action=read',
      spaces
    )
    expect(grant).toEqual({
      scope: 'atproto space:com.example.empty space:*?action=read',
      spaceTitles: {}
    })
    expect(resolvePdsSpaceType).toHaveBeenCalledTimes(1)
  })

  it('keeps the space permissions a set carries under its own authority', async () => {
    vi.mocked(resolvePdsPermissionSet).mockResolvedValue({
      type: 'permission-set',
      permissions: [
        {
          type: 'permission',
          resource: 'space',
          spaceType: 'app.example.list',
          collection: ['app.example.item']
        },
        {
          type: 'permission',
          resource: 'space',
          spaceType: 'com.other.list',
          collection: ['com.other.item']
        }
      ]
    })
    vi.mocked(resolvePdsSpaceType).mockResolvedValue({
      type: 'space',
      title: 'Lists',
      collections: ['app.example.item']
    })
    const on = await buildPdsOAuthGrant(
      'atproto include:app.example.authBasic',
      spaces
    )
    expect(on.scope).toBe(
      'atproto space:app.example.list?collection=app.example.item'
    )
    expect(on.spaceTitles).toEqual({ 'app.example.list': 'Lists' })
    const off = await buildPdsOAuthGrant(
      'atproto include:app.example.authBasic',
      { spaces: false }
    )
    expect(off).toEqual({ scope: 'atproto', spaceTitles: {} })
  })
})

describe('buildPdsOAuthGrant with a set’s space permissions', () => {
  beforeEach(() => {
    vi.mocked(resolvePdsPermissionSet).mockReset()
    vi.mocked(resolvePdsSpaceType).mockReset()
  })

  it('keeps other authorities a set names up to the cap, beside the app’s own', async () => {
    vi.mocked(resolvePdsPermissionSet).mockResolvedValue({
      type: 'permission-set',
      permissions: ['*', 'did:plc:asked0', 'did:plc:tenth', 'did:plc:over'].map(
        (authority) => ({
          type: 'permission',
          resource: 'space',
          spaceType: 'app.example.list',
          authority
        })
      )
    })
    vi.mocked(resolvePdsSpaceType).mockResolvedValue({
      type: 'space',
      collections: []
    })
    const asked = Array.from(
      { length: 9 },
      (_, i) => `space:app.example.list?authority=did:plc:asked${i}`
    )
    const { scope } = await buildPdsOAuthGrant(
      ['atproto', ...asked, 'include:app.example.authBasic'].join(' '),
      { spaces: true }
    )
    expect(scope.split(' ')).toEqual([
      'atproto',
      ...asked,
      'space:app.example.list?authority=*',
      'space:app.example.list?authority=did:plc:tenth'
    ])
  })

  it('refuses too many authorities the app asks for itself, looking nothing up', async () => {
    await expect(
      buildPdsOAuthGrant(
        Array.from(
          { length: 11 },
          (_, i) => `space:app.example.list?authority=did:plc:asked${i}`
        ).join(' '),
        { spaces: true }
      )
    ).rejects.toBeInstanceOf(PdsUnsupportedScopeError)
    expect(resolvePdsSpaceType).not.toHaveBeenCalled()
  })

  it('keeps at most ten space types from a set, looking up no more', async () => {
    vi.mocked(resolvePdsPermissionSet).mockResolvedValue({
      type: 'permission-set',
      permissions: Array.from({ length: 11 }, (_, i) => ({
        type: 'permission',
        resource: 'space',
        spaceType: `app.example.type${i}`
      }))
    })
    vi.mocked(resolvePdsSpaceType).mockResolvedValue({
      type: 'space',
      collections: []
    })
    const { scope } = await buildPdsOAuthGrant(
      'atproto include:app.example.authBasic',
      { spaces: true }
    )
    expect(scope.split(' ')).toEqual([
      'atproto',
      ...Array.from({ length: 10 }, (_, i) => `space:app.example.type${i}`)
    ])
    expect(resolvePdsSpaceType).toHaveBeenCalledTimes(10)
  })

  it('drops a set’s 11th space type when the app asked for ten itself, without an error', async () => {
    const direct = Array.from(
      { length: 10 },
      (_, i) => `space:app.example.type${i}`
    )
    vi.mocked(resolvePdsPermissionSet).mockResolvedValue({
      type: 'permission-set',
      permissions: [
        {
          type: 'permission',
          resource: 'space',
          spaceType: 'app.example.eleventh'
        }
      ]
    })
    vi.mocked(resolvePdsSpaceType).mockResolvedValue({
      type: 'space',
      collections: []
    })
    const { scope } = await buildPdsOAuthGrant(
      ['atproto', ...direct, 'include:app.example.authBasic'].join(' '),
      { spaces: true }
    )
    expect(scope.split(' ')).toEqual(['atproto', ...direct])
    expect(resolvePdsSpaceType).toHaveBeenCalledTimes(10)
    expect(resolvePdsSpaceType).not.toHaveBeenCalledWith('app.example.eleventh')
  })

  it('drops a bare space permission a set carries whose type cannot be loaded', async () => {
    vi.mocked(resolvePdsPermissionSet).mockResolvedValue({
      type: 'permission-set',
      permissions: [
        { type: 'permission', resource: 'space', spaceType: 'app.example.list' }
      ]
    })
    vi.mocked(resolvePdsSpaceType).mockRejectedValue(
      new PdsSpaceTypeError('app.example.list')
    )
    await expect(
      buildPdsOAuthGrant('atproto include:app.example.authBasic', {
        spaces: true
      })
    ).resolves.toEqual({ scope: 'atproto', spaceTitles: {} })
  })
})

describe('getPdsOAuthSpaceAuthorities', () => {
  it('lists each authority named by DID once', () => {
    expect(
      getPdsOAuthSpaceAuthorities([
        'atproto',
        'space:com.example.forum',
        'space:com.example.forum?authority=*',
        'space:com.example.forum?authority=did:plc:one',
        'space?spaceType=com.example.notes&authority=did:plc:one',
        'space:*?authority=did:web:two.example&action=read'
      ])
    ).toEqual(['did:plc:one', 'did:web:two.example'])
  })
})

describe('resolvePdsOAuthTokenScope', () => {
  const DID = 'did:plc:owner'

  it('resolves authority=self to the DID while the account may use Spaces', () => {
    expect(
      resolvePdsOAuthTokenScope(
        'atproto space:com.example.bookmarks?collection=com.example.bookmark space:com.example.shared?authority=did:plc:other repo:app.bsky.feed.post',
        { did: DID, spaces: true }
      ).split(' ')
    ).toEqual([
      'atproto',
      'space:com.example.bookmarks?authority=did:plc:owner&collection=com.example.bookmark',
      'space:com.example.shared?authority=did:plc:other',
      'repo:app.bsky.feed.post'
    ])
  })

  it('keeps a scope already resolved, as a refresh holds it, until the account may not use Spaces', () => {
    const resolved =
      'atproto space:com.example.bookmarks?authority=did:plc:owner&collection=com.example.bookmark space:*?authority=* space:com.example.shared?authority=did:plc:other'
    expect(
      resolvePdsOAuthTokenScope(resolved, { did: DID, spaces: true })
    ).toBe(resolved)
    expect(
      resolvePdsOAuthTokenScope(resolved, { did: DID, spaces: false })
    ).toBe('atproto')
  })

  it('drops every space: permission otherwise', () => {
    expect(
      resolvePdsOAuthTokenScope(
        'atproto space?spaceType=com.example.notes transition:generic',
        { did: DID, spaces: false }
      )
    ).toBe('atproto transition:generic')
    expect(
      resolvePdsOAuthTokenScope('atproto space?spaceType=com.example.notes', {
        did: DID,
        spaces: true
      })
    ).toBe('atproto space:com.example.notes?authority=did:plc:owner')
    expect(
      withoutPdsSpacePermissions(
        'atproto space?spaceType=com.example.notes space:com.example.bookmarks repo:app.bsky.feed.post'
      )
    ).toBe('atproto repo:app.bsky.feed.post')
    expect(
      resolvePdsOAuthTokenScope(
        'atproto space:com.example.bookmarks transition:generic',
        { did: DID, spaces: false }
      )
    ).toBe('atproto transition:generic')
  })

  it('grants a resolved permission only for the account the token is for', () => {
    const permissions = new PdsScopePermissions(
      resolvePdsOAuthTokenScope(
        'atproto space:com.example.bookmarks?collection=com.example.bookmark',
        { did: DID, spaces: true }
      )
    )
    const space = { spaceType: 'com.example.bookmarks', skey: 'self' }
    expect(
      permissions.allowsSpace({ ...space, authority: DID } as SpaceTarget, {
        action: 'create',
        collection: 'com.example.bookmark'
      })
    ).toBe(true)
    expect(
      permissions.allowsSpace(
        { ...space, authority: 'did:plc:other' } as SpaceTarget,
        { action: 'create', collection: 'com.example.bookmark' }
      )
    ).toBe(false)
    expect(
      permissions.allowsSpace({ ...space, authority: DID } as SpaceTarget, {
        action: 'create',
        collection: 'com.example.other'
      })
    ).toBe(false)
  })

  it('grants no space access to transition:generic', () => {
    expect(
      new PdsScopePermissions('atproto transition:generic').allowsSpace(
        {
          spaceType: 'com.example.bookmarks',
          authority: DID,
          skey: 'self'
        },
        { action: 'read_self' }
      )
    ).toBe(false)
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
