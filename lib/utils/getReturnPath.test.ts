import { getReturnPath } from './getReturnPath'

const PROFILE = '/@ada@example.com'
const POST = `${PROFILE}/0198c1f2-7a3b-7c4d-8e5f-0123456789ab`
// As createNote makes the `url` of a post.
const LOCAL_POST = '/@ada/0198c1f2-7a3b-7c4d-8e5f-0123456789ab'
const TOKEN = 'dGhpc19pc19hX3Rva2VuMQ'

describe('getReturnPath', () => {
  it.each([
    ['a profile', PROFILE],
    ['a profile without its domain', '/@ada'],
    ['a post at its own address', LOCAL_POST],
    ['a profile on another port', '/@ada@localhost:3000'],
    ['who follows it', `${PROFILE}/followers`],
    ['whom it follows', `${PROFILE}/following`],
    ['a post', POST],
    [
      'a post named by the hash of its address',
      `${PROFILE}/${'a1'.repeat(32)}`
    ],
    ['an album', `${PROFILE}/albums/7f0e4d8a-1b2c-4d3e-9f40-0123456789ab`],
    ['a hashtag', '/tags/running'],
    ['a hashtag in another script', '/tags/caf%C3%A9'],
    ['a shared route', `/u/routes/${TOKEN}`],
    ['a shared heatmap', `/u/heatmaps/${TOKEN}`]
  ])('keeps %s', (_, path) => {
    expect(getReturnPath(path)).toBe(path)
  })

  it.each([
    ['a query', `${POST}?note=call+us`, POST],
    ['a hash', `${POST}#call-us`, POST],
    [
      'encoded signs in a handle',
      '/%40ada%40localhost%3A80',
      '/@ada@localhost:80'
    ],
    ['letters as typed', '/tags/café', '/tags/caf%C3%A9'],
    ['a parent folder', `/x/..${POST}`, POST]
  ])('gives the plain address of a page with %s', (_, value, path) => {
    expect(getReturnPath(value)).toBe(path)
    expect(getReturnPath(path)).toBe(path)
  })

  it('reads the first of a repeated query value', () => {
    expect(getReturnPath([POST, '//evil.example'])).toBe(POST)
    expect(getReturnPath(['//evil.example', POST])).toBeUndefined()
  })

  it('takes a hashtag of at most 64 characters', () => {
    const tag = (length: number) => `/tags/${'é'.repeat(length)}`
    expect(getReturnPath(tag(64))).toBe(`/tags/${'%C3%A9'.repeat(64)}`)
    expect(getReturnPath(tag(65))).toBeUndefined()
    expect(getReturnPath(tag(500))).toBeUndefined()
  })

  it('counts the length of what it returns, encoded', () => {
    const tag = (length: number) => `/tags/${'日'.repeat(length)}`
    expect(getReturnPath(tag(56))).toHaveLength(510)
    expect(getReturnPath(tag(57))).toBeUndefined()
  })

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['an empty string', ''],
    ['an uploaded file', new File([], 'x')],
    ['Home', '/'],
    ['Home with a query', '/?a=1'],
    ['another site', 'https://evil.example/'],
    ['a script', 'javascript:alert(1)'],
    ['a relative path', 'tags/running'],
    ['a protocol-relative address', '//evil.example'],
    ['a protocol-relative handle', '//@ada@example.com'],
    ['a backslash', '/\\evil.example'],
    ['a tab before a slash', '/\t/evil.example'],
    ['an encoded line break', `${PROFILE}%0d%0aBcc`],
    ['an encoded slash', `${PROFILE}%2f..%2fauth`],
    ['an encoded protocol-relative address', '/%2f%2fevil.example'],
    ['a path that resolves to a protocol-relative one', '/a/..//evil.example'],
    ['a broken escape', '/tags/100%done'],
    ['an API address', '/api/v1/accounts'],
    ['the sign-in page', '/auth/signin?redirectBack=%2F'],
    ['an app authorization', '/oauth/authorize?client_id=1'],
    ['a path that resolves to the sign-in page', `${PROFILE}/../auth/signin`],
    ['a page of the signed-in app', '/settings'],
    ['a policy', '/terms-of-service'],
    ['words after a profile', `${PROFILE}/you-have-won-call-us`],
    ['words as a species', `${PROFILE}/species/you-have-won`],
    ['an address as a post', `${PROFILE}/https%3A%2F%2Fevil.example`],
    ['words as a handle', '/@you%20have%20won@example.com'],
    ['words after a profile without its domain', '/@ada/you-have-won'],
    ['words as a hashtag', '/tags/you%20have%20won'],
    ['hyphenated words as a hashtag', '/tags/you-have-won'],
    ['words as a share token', '/u/routes/you-have-won-call-us-right-now'],
    ['an endless username', `/@${'a'.repeat(65)}@example.com`],
    ['an endless domain', `/@ada@${'a.'.repeat(200)}com`]
  ])('refuses %s', (_, value) => {
    expect(getReturnPath(value)).toBeUndefined()
  })
})
