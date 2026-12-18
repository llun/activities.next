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
    ['/tags/2026_rides.rss', '/api/rss/tags/2026_rides']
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
    '/tags/日本語.rss',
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
