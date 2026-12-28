import { getReturnPath } from './getReturnPath'

describe('getReturnPath', () => {
  it.each([
    '/@ada@example.com/123',
    '/@ada@example.com/https%3A%2F%2Fexample.com%2Fusers%2Fada%2Fstatuses%2F1',
    '/tags/caf%C3%A9',
    '/u/routes/abc?view=map',
    // Names that only start like an excluded page.
    '/authors',
    '/authorize_interaction?uri=acct%3Aada%40example.com'
  ])('keeps %s', (path) => {
    expect(getReturnPath(path)).toBe(path)
  })

  it('reads the first of a repeated query value', () => {
    expect(getReturnPath(['/@ada/1', '//evil.example'])).toBe('/@ada/1')
    expect(getReturnPath(['//evil.example', '/@ada/1'])).toBeUndefined()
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
    ['a relative path', 'auth'],
    ['a protocol-relative address', '//evil.example'],
    ['a backslash', '/\\evil.example'],
    ['a tab before a slash', '/\t/evil.example'],
    ['a line break', '/@ada\r\nBcc: x'],
    ['an encoded line break', '/@ada%0d%0aBcc'],
    ['an encoded null', '/@ada%00'],
    ['an encoded protocol-relative address', '/%2f%2fevil.example'],
    ['an encoded second slash', '/%2fevil.example'],
    ['an encoded backslash', '/%5cevil.example'],
    ['a path that resolves to a protocol-relative one', '/a/..//evil.example'],
    ['the same, encoded', '/a/%2e%2e//evil.example'],
    ['an encoded parent folder', '/a/%2e%2e%2fauth'],
    ['a broken escape', '/100%done'],
    ['an API address', '/api/v1/accounts'],
    ['the sign-in page', '/auth/signin?redirectBack=%2F'],
    ['the auth folder', '/auth'],
    ['an app authorization', '/oauth/authorize?client_id=1'],
    ['a sign-in page in capitals', '/AUTH/signin'],
    ['an encoded sign-in page', '/%61uth/signin'],
    ['a sign-in page with an encoded slash', '/auth%2Fsignin'],
    ['a path that resolves to the sign-in page', '/@ada/../auth/signin'],
    ['an asset', '/_next/static/x.js'],
    ['an endless path', `/@${'a'.repeat(600)}`]
  ])('refuses %s', (_, value) => {
    expect(getReturnPath(value)).toBeUndefined()
  })
})
