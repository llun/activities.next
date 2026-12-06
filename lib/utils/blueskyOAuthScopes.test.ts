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
