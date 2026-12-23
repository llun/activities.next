import {
  currentOAuthApproval,
  describeBlueskyOAuthScopes,
  mergeOAuthApproval,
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
        text: "Read other members' Bookmarks data in your own spaces",
        nsid: 'com.example.bookmarks'
      },
      {
        text: 'Create, change or delete your own Bookmarks spaces',
        nsid: 'com.example.bookmarks'
      },
      {
        text: 'Choose who else can read and write in your own Bookmarks spaces, even everyone, or leave that choice to another service',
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
      { text: 'Read your private Empty data', nsid: 'com.example.empty' },
      {
        text: "Read other members' Empty data in your own spaces",
        nsid: 'com.example.empty'
      }
    ])
  })

  it('merges one type’s permissions into one data line', () => {
    expect(
      describeBlueskyOAuthScopes(
        [
          'atproto',
          'space:com.example.bookmarks?action=read',
          'space:com.example.bookmarks?collection=com.example.bookmark&action=create'
        ],
        { spaceTitles: titles }
      ).spaces
    ).toEqual([
      {
        text: 'Read and change your private Bookmarks data',
        nsid: 'com.example.bookmarks'
      },
      {
        text: "Read other members' Bookmarks data in your own spaces",
        nsid: 'com.example.bookmarks'
      }
    ])
  })

  it('covers every type for space:*', () => {
    expect(
      describeBlueskyOAuthScopes(['atproto', 'space:*?manage=delete']).spaces
    ).toEqual([
      { text: 'Read all your private space data', nsid: null },
      { text: "Read other members' data in your own spaces", nsid: null },
      { text: 'Delete any of your own spaces', nsid: null }
    ])
  })

  const linesFor = (scopes: string[], options: { signedInDid?: string } = {}) =>
    describeBlueskyOAuthScopes(scopes, {
      spaceTitles: titles,
      spaceAuthorities: { 'did:plc:club': 'club.example' },
      ...options
    }).spaces

  it('names the authority by its handle, or its DID, and says when other members’ data is read', () => {
    const nsid = 'com.example.bookmarks'
    const scope = (authority: string) =>
      `space:${nsid}?authority=${authority}&collection=com.example.bookmark`
    expect(linesFor([scope('did:plc:club'), scope('did:plc:unnamed')])).toEqual(
      [
        {
          text: 'Read and change your Bookmarks data in spaces run by club.example',
          nsid
        },
        {
          text: "Read other members' Bookmarks data in spaces run by club.example",
          nsid
        },
        {
          text: 'Read and change your Bookmarks data in spaces run by did:plc:unnamed',
          nsid
        },
        {
          text: "Read other members' Bookmarks data in spaces run by did:plc:unnamed",
          nsid
        }
      ]
    )
  })

  it('says nothing of other members for read_self', () => {
    expect(
      linesFor([
        'space:com.example.bookmarks?authority=did:plc:club&action=read_self',
        'space:com.example.bookmarks?action=read_self'
      ]).map(({ text }) => text)
    ).toEqual([
      'Read your Bookmarks data in spaces run by club.example',
      'Read your private Bookmarks data'
    ])
  })

  it('covers any authority for authority=*, and every type of one', () => {
    const texts = (scope: string) => linesFor([scope]).map(({ text }) => text)
    expect(
      texts(
        'space:com.example.bookmarks?authority=*&collection=*&manage=create'
      )
    ).toEqual([
      'Read and change your Bookmarks data in any space, whoever runs it',
      "Read other members' Bookmarks data in any space you belong to",
      'Create your own Bookmarks spaces',
      'Choose who else can read and write in your own Bookmarks spaces, even everyone, or leave that choice to another service'
    ])
    expect(texts('space:*?authority=*&collection=*&manage=delete')).toEqual([
      'Read and change all your data in any space, whoever runs it',
      "Read other members' data in any space you belong to",
      'Delete any of your own spaces'
    ])
    // Managing another authority's spaces is nothing an account can do.
    expect(
      texts('space:*?authority=did:plc:club&action=read&manage=update')
    ).toEqual([
      'Read all your data in spaces run by club.example',
      "Read other members' data in spaces run by club.example"
    ])
  })

  it('reads the DID that signs in as the account’s own spaces, and says a line once', () => {
    expect(
      linesFor(
        [
          'space:com.example.bookmarks?authority=did:plc:club&action=read_self&manage=create',
          'space:com.example.bookmarks?authority=*&action=read_self&manage=create'
        ],
        { signedInDid: 'did:plc:club' }
      ).map(({ text }) => text)
    ).toEqual([
      'Read your Bookmarks data in any space, whoever runs it',
      'Create your own Bookmarks spaces',
      'Choose who else can read and write in your own Bookmarks spaces, even everyone, or leave that choice to another service',
      'Read your private Bookmarks data'
    ])
  })

  it('puts the widest reach first, and keeps the asked order within each', () => {
    const bookmarks = (authority: string) =>
      `space:com.example.bookmarks?authority=${authority}&action=read_self`
    const notes = (authority: string) =>
      `space:com.example.notes?authority=${authority}&action=read_self`
    expect(
      linesFor([
        notes('self'),
        bookmarks('self'),
        notes('did:plc:unnamed'),
        bookmarks('did:plc:club'),
        notes('*'),
        bookmarks('*')
      ]).map(({ text }) => text)
    ).toEqual([
      'Read your com.example.notes data in any space, whoever runs it',
      'Read your Bookmarks data in any space, whoever runs it',
      'Read your com.example.notes data in spaces run by did:plc:unnamed',
      'Read your Bookmarks data in spaces run by club.example',
      'Read your private com.example.notes data',
      'Read your private Bookmarks data'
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
    expect(summary.spaces).toHaveLength(2)
  })
})

describe('approvals of space permissions', () => {
  const SPACE = 'space:com.example.bookmarks?action=read'

  it('stand only when given under the words that name other members', () => {
    const old = `atproto transition:generic ${SPACE} space?spaceType=a.b.c`
    expect(currentOAuthApproval(old)).toEqual(['atproto', 'transition:generic'])
    expect(currentOAuthApproval(null)).toEqual([])
    const approval = mergeOAuthApproval(null, ['atproto', SPACE])
    expect(currentOAuthApproval(approval)).toEqual(
      expect.arrayContaining(['atproto', SPACE])
    )
  })

  it('are not brought back by approving something else', () => {
    // Under the old words, then again for a permission that is no space's.
    const old = `atproto ${SPACE}`
    expect(mergeOAuthApproval(old, ['atproto', 'transition:email'])).toBe(
      'atproto transition:email'
    )
    // Nor by approving another space permission.
    const other = 'space:com.example.notes'
    expect(
      currentOAuthApproval(mergeOAuthApproval(old, ['atproto', other]))
    ).not.toContain(SPACE)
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

  it('never takes one space permission for another authority or action', () => {
    const type = 'space:com.example.bookmarks'
    const permissions = [
      type,
      `${type}?action=read_self`,
      `${type}?action=read`,
      `${type}?authority=did:plc:club`,
      `${type}?authority=did:plc:club&action=read_self`,
      `${type}?authority=did:plc:other`,
      `${type}?authority=*`,
      `${type}?authority=*&action=read_self`
    ]
    for (const held of permissions) {
      for (const wanted of permissions) {
        expect(oauthScopesCover(held, [wanted]), `${held} for ${wanted}`).toBe(
          held === wanted
        )
      }
    }
  })

  it('splits on spaces and ignores empty values', () => {
    expect(splitOAuthScopes(' atproto  transition:generic ')).toEqual([
      'atproto',
      'transition:generic'
    ])
    expect(splitOAuthScopes(undefined)).toEqual([])
  })
})
