import {
  describeBlueskyOAuthScopes,
  oauthScopesCover,
  splitOAuthScopes
} from './blueskyOAuthScopes'

describe('describeBlueskyOAuthScopes', () => {
  it('says only who you are for the bare atproto scope', () => {
    const { can, cannot } = describeBlueskyOAuthScopes(['atproto'])
    expect(can).toEqual(['Know which Bluesky account is yours'])
    expect(cannot).toContain("can't post")
  })

  it('lists generic access and says it cannot read messages', () => {
    const { can, cannot } = describeBlueskyOAuthScopes([
      'atproto',
      'transition:generic'
    ])
    expect(can).toHaveLength(4)
    expect(can.join(' ')).not.toContain('direct messages')
    expect(cannot).toContain('direct messages')
  })

  it('adds messages only on top of generic access', () => {
    const withGeneric = describeBlueskyOAuthScopes([
      'atproto',
      'transition:generic',
      'transition:chat.bsky'
    ])
    expect(withGeneric.can).toContain('Read and send your direct messages')
    expect(withGeneric.cannot).not.toContain('direct messages')

    const alone = describeBlueskyOAuthScopes([
      'atproto',
      'transition:chat.bsky'
    ])
    expect(alone.can).not.toContain('Read and send your direct messages')
  })

  it('adds the email line for the email scope', () => {
    expect(
      describeBlueskyOAuthScopes(['atproto', 'transition:email']).can
    ).toContain('See your email address')
  })
})

describe('describeBlueskyOAuthScopes with granular permissions', () => {
  it('names record types in plain words, by action', () => {
    const { can, cannot } = describeBlueskyOAuthScopes([
      'atproto',
      'repo:app.bsky.feed.post?action=create',
      'repo:app.bsky.feed.like',
      'repo:com.example.thing?action=create'
    ])
    expect(can).toEqual([
      'Create your posts, and records of type com.example.thing',
      'Create, change and delete your likes'
    ])
    expect(cannot).toContain("can't do anything else")
  })

  it('says all records for a wildcard collection', () => {
    expect(describeBlueskyOAuthScopes(['atproto', 'repo:*']).can).toEqual([
      'Create, change and delete all your Bluesky records'
    ])
  })

  it('lists uploads, features and messages', () => {
    const { can } = describeBlueskyOAuthScopes([
      'atproto',
      'blob:image/*',
      'blob:video/*',
      'rpc:app.bsky.feed.getTimeline?aud=did:web:api.bsky.app%23bsky_appview',
      'rpc:chat.bsky.convo.sendMessage?aud=did:web:api.bsky.chat%23bsky_chat'
    ])
    expect(can).toEqual([
      'Upload images',
      'Upload video',
      'Use Bluesky features as you: get timeline',
      'Read and send your direct messages'
    ])
  })

  it('shows email reading and says account settings stay on the website', () => {
    const { can, cannot } = describeBlueskyOAuthScopes([
      'atproto',
      'account:email',
      'account:email?action=manage',
      'identity:handle'
    ])
    expect(can).toEqual(['See your email address'])
    expect(cannot).toContain('stay on this website')
  })

  it('adds messages to generic access only for chat permissions', () => {
    const { can, cannot } = describeBlueskyOAuthScopes([
      'atproto',
      'transition:generic',
      'rpc:chat.bsky.convo.getLog?aud=did:web:api.bsky.chat%23bsky_chat'
    ])
    expect(can).toHaveLength(5)
    expect(can).toContain('Read and send your direct messages')
    expect(cannot).not.toContain('direct messages')
  })

  // Each of these grants what the screen must say, however it is written.
  it('says messages for any method, and email for managing it', () => {
    const generic = describeBlueskyOAuthScopes([
      'atproto',
      'transition:generic',
      'rpc:*?aud=did:web:api.bsky.chat%23bsky_chat'
    ])
    expect(generic.can).toContain('Read and send your direct messages')
    expect(generic.cannot).not.toContain('direct messages')
    expect(
      describeBlueskyOAuthScopes([
        'atproto',
        'rpc:*?aud=did:web:api.bsky.chat%23bsky_chat'
      ]).can
    ).toContain('Read and send your direct messages')
    expect(
      describeBlueskyOAuthScopes(['atproto', 'account:email?action=manage']).can
    ).toContain('See your email address')
  })

  it('says settings stay on the website only when asked to change them', () => {
    expect(
      describeBlueskyOAuthScopes(['atproto', 'account:status']).cannot
    ).not.toContain('account settings')
    expect(
      describeBlueskyOAuthScopes(['atproto', 'account:status?action=manage'])
        .cannot
    ).toContain('stay on this website')
  })

  it('names every record type Bluesky knows, in any order', () => {
    const [line] = describeBlueskyOAuthScopes([
      'atproto',
      'repo:app.bsky.graph.listitem?action=create',
      'repo:app.bsky.feed.threadgate?action=create',
      'repo:app.bsky.feed.postgate?action=create',
      'repo:app.bsky.feed.generator?action=create',
      'repo:app.bsky.graph.starterpack?action=create',
      'repo:app.bsky.actor.status?action=create',
      'repo:app.bsky.graph.follow?action=create'
    ]).can
    expect(line).toContain('follows')
    expect(line).not.toContain('more')
  })
})

describe('describeBlueskyOAuthScopes with space permissions', () => {
  const titles = { 'com.example.bookmarks': 'Bookmarks' }

  it('names the type by its title with the NSID under it', () => {
    const { can, spaces, cannot } = describeBlueskyOAuthScopes(
      [
        'atproto',
        'space:com.example.bookmarks?collection=com.example.bookmark&manage=create&manage=update&manage=delete'
      ],
      { spaceTitles: titles }
    )
    expect(can).toEqual([])
    expect(spaces).toEqual([
      {
        text: 'Read and change your private Bookmarks data',
        nsid: 'com.example.bookmarks'
      },
      {
        text: 'Create, change or delete Bookmarks spaces',
        nsid: 'com.example.bookmarks'
      }
    ])
    expect(cannot).toContain("can't do anything else")
  })

  it('names a type with no title by its NSID alone', () => {
    expect(
      describeBlueskyOAuthScopes([
        'atproto',
        'space:com.example.notes?action=read_self'
      ]).spaces
    ).toEqual([
      { text: 'Read your private com.example.notes data', nsid: null }
    ])
  })

  it('says read only for a type that declares no collections', () => {
    expect(
      describeBlueskyOAuthScopes(['atproto', 'space:com.example.empty'], {
        spaceTitles: { 'com.example.empty': 'Empty' }
      }).spaces
    ).toEqual([
      { text: 'Read your private Empty data', nsid: 'com.example.empty' }
    ])
  })

  it('merges one type’s permissions and says when other accounts’ spaces are in', () => {
    expect(
      describeBlueskyOAuthScopes(
        [
          'atproto',
          'space:com.example.bookmarks?action=read',
          'space:com.example.bookmarks?authority=*&collection=com.example.bookmark&action=create'
        ],
        { spaceTitles: titles }
      ).spaces
    ).toEqual([
      {
        text: 'Read and change Bookmarks data in your spaces and ones you belong to',
        nsid: 'com.example.bookmarks'
      }
    ])
  })

  it('covers every type for space:*', () => {
    expect(
      describeBlueskyOAuthScopes(['atproto', 'space:*?manage=delete']).spaces
    ).toEqual([
      { text: 'Read all your private space data', nsid: null },
      { text: 'Delete any of your spaces', nsid: null }
    ])
  })

  it('adds space lines beside generic access', () => {
    const summary = describeBlueskyOAuthScopes(
      [
        'atproto',
        'transition:generic',
        'space:com.example.bookmarks?collection=com.example.bookmark'
      ],
      { spaceTitles: titles }
    )
    expect(summary.can).toHaveLength(4)
    expect(summary.spaces).toHaveLength(1)
  })
})

describe('oauthScopesCover', () => {
  it('holds when every wanted scope is approved', () => {
    expect(oauthScopesCover('atproto transition:generic', ['atproto'])).toBe(
      true
    )
    expect(oauthScopesCover('atproto', [])).toBe(true)
  })

  it('fails for a missing approval or a wider request', () => {
    expect(oauthScopesCover(null, ['atproto'])).toBe(false)
    expect(oauthScopesCover('atproto', ['atproto', 'transition:generic'])).toBe(
      false
    )
  })

  it('splits on spaces and ignores empty values', () => {
    expect(splitOAuthScopes(' atproto  transition:generic ')).toEqual([
      'atproto',
      'transition:generic'
    ])
    expect(splitOAuthScopes(undefined)).toEqual([])
  })
})
