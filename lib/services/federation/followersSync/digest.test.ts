import {
  computeFollowersDigest,
  getUrlPrefix,
  isIdUnderPrefix
} from '@/lib/services/federation/followersSync/digest'

describe('computeFollowersDigest', () => {
  it('is 64 zeros for no followers', () => {
    expect(computeFollowersDigest([])).toBe('0'.repeat(64))
  })

  it('is the SHA-256 of a single id', () => {
    expect(computeFollowersDigest(['https://example.com/users/alice'])).toBe(
      '31333f4587c5ace1557abd300fd4cb28519c041c6b26e95c2ce2b55a75b7ae13'
    )
  })

  it('matches the XOR of SHA-256 digests Mastodon computes, in any order', () => {
    // Golden value from an independent XOR-of-SHA-256 implementation.
    const golden =
      '830d6bd2c4858569d2dba08ba290174a2a5a00d2c632457a0ee1fc83d0708309'
    expect(
      computeFollowersDigest([
        'https://example.com/users/alice',
        'https://example.com/users/bob'
      ])
    ).toBe(golden)
    expect(
      computeFollowersDigest([
        'https://example.com/users/bob',
        'https://example.com/users/alice'
      ])
    ).toBe(golden)
  })
})

describe('getUrlPrefix', () => {
  it.each([
    ['https://example.com/users/alice', 'https://example.com'],
    ['https://example.com:8443/inbox', 'https://example.com:8443'],
    ['http://example.com', 'http://example.com'],
    ['ftp://example.com/x', null],
    ['not a url', null]
  ])('reads %s as %s', (url, prefix) => {
    expect(getUrlPrefix(url)).toBe(prefix)
  })
})

describe('isIdUnderPrefix', () => {
  it.each([
    ['https://example.com/users/alice', true],
    ['https://example.com', true],
    ['https://example.com.evil/users/alice', false],
    ['https://example.com:8443/users/alice', false],
    ['http://example.com/users/alice', false]
  ])('%s under https://example.com is %s', (id, expected) => {
    expect(isIdUnderPrefix(id, 'https://example.com')).toBe(expected)
  })
})
