import {
  getProfileFitnessRssPath,
  getProfileRssPath,
  getRssFeedRewrite,
  getTagRssPath
} from './rssFeedPaths'

describe('getRssFeedRewrite', () => {
  it.each([
    ['/@alice.rss', '/api/rss/users/alice'],
    ['/@alice.name-test.rss', '/api/rss/users/alice.name-test'],
    ['/@.legacy.rss', '/api/rss/users/.legacy'],
    ['/users/alice.rss', '/api/rss/users/alice'],
    ['/@alice/fitness.rss', '/api/rss/users/alice/fitness'],
    ['/tags/birds.rss', '/api/rss/tags/birds'],
    ['/tags/2026_rides.rss', '/api/rss/tags/2026_rides'],
    // The pathname the proxy sees is percent-encoded.
    ['/tags/eisv%C3%B6gel.rss', '/api/rss/tags/eisv%C3%B6gel'],
    ['/tags/eisvo%CC%88gel.rss', '/api/rss/tags/eisv%C3%B6gel'],
    [
      '/tags/%E0%B8%84%E0%B9%88%E0%B8%B3.rss',
      '/api/rss/tags/%E0%B8%84%E0%B9%88%E0%B8%B3'
    ],
    ['/tags/日本語.rss', '/api/rss/tags/%E6%97%A5%E6%9C%AC%E8%AA%9E']
  ])('rewrites %s to %s', (pathname, expected) => {
    expect(getRssFeedRewrite(pathname)?.path).toBe(expected)
  })

  it.each([
    '/@alice',
    '/@alice@llun.social.rss',
    '/@alice.rss@llun.social',
    '/@alice/123.rss',
    '/@alice/fitness',
    '/@..rss',
    '/@...rss',
    '/users/..rss',
    '/@../fitness.rss',
    '/@alice%2Fbob.rss',
    '/tags/birds',
    '/tags/123.rss',
    '/tags/a%2Fb.rss',
    '/tags/%2E%2E.rss',
    '/tags/%zz.rss',
    '/tags/%F0%9F%8E%89.rss',
    '/tags/a/b.rss',
    '/api/rss/users/alice'
  ])('leaves %s alone', (pathname) => {
    // `/@..rss` and `/@...rss` name the dot segments `.` and `..`, which
    // would collapse onto `/api/rss/users`.
    expect(getRssFeedRewrite(pathname)).toBeNull()
  })
})

describe('collidesWithActor', () => {
  // A dotted local username makes `/users/river.rss` and `/@river.rss` the
  // id and handle of an actor named `river.rss` too; the proxy lets an
  // ActivityPub request for those through to the actor.
  it.each([
    ['/@river.rss', true],
    ['/users/river.rss', true],
    ['/@river/fitness.rss', false],
    ['/tags/birds.rss', false]
  ])('%s collides: %s', (pathname, expected) => {
    expect(getRssFeedRewrite(pathname)?.collidesWithActor).toBe(expected)
  })
})

describe('feed path builders', () => {
  it('builds the public addresses', () => {
    expect(getProfileRssPath('alice')).toBe('/@alice.rss')
    expect(getProfileFitnessRssPath('alice')).toBe('/@alice/fitness.rss')
    expect(getTagRssPath('birds')).toBe('/tags/birds.rss')
    expect(getTagRssPath('นก')).toBe('/tags/%E0%B8%99%E0%B8%81.rss')
  })

  it('round-trips through the rewrite', () => {
    expect(getRssFeedRewrite(getProfileRssPath('a.b-c'))?.path).toBe(
      '/api/rss/users/a.b-c'
    )
    expect(getRssFeedRewrite(getProfileFitnessRssPath('a.b-c'))?.path).toBe(
      '/api/rss/users/a.b-c/fitness'
    )
  })
})
