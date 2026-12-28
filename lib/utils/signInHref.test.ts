import {
  signInHref,
  signUpHref,
  withRedirectBack
} from '@/lib/utils/signInHref'

describe('withRedirectBack', () => {
  it('adds to a page that already has a query', () => {
    expect(
      withRedirectBack(
        '/auth/signin?signedUp=1',
        '/@ada@example.com/0198c1f2-7a3b-7c4d-8e5f-0123456789ab'
      )
    ).toBe(
      '/auth/signin?signedUp=1&redirectBack=%2F%40ada%40example.com%2F0198c1f2-7a3b-7c4d-8e5f-0123456789ab'
    )
  })
})

describe('signUpHref', () => {
  it('comes back to the page the visitor was on, when it is one', () => {
    expect(
      signUpHref('/@ada@example.com/0198c1f2-7a3b-7c4d-8e5f-0123456789ab')
    ).toBe(
      '/auth/signup?redirectBack=%2F%40ada%40example.com%2F0198c1f2-7a3b-7c4d-8e5f-0123456789ab'
    )
    expect(signUpHref('/')).toBe('/auth/signup')
    expect(signUpHref('//evil.example')).toBe('/auth/signup')
  })
})

describe('signInHref', () => {
  it('comes back to the page the visitor was on', () => {
    expect(signInHref('/@ada@example.com/followers')).toBe(
      '/auth/signin?redirectBack=%2F%40ada%40example.com%2Ffollowers'
    )
  })

  it.each([null, undefined, '', '/', '//evil.example', '/\\evil.example'])(
    'falls back to the plain sign-in page for %j',
    (path) => {
      expect(signInHref(path)).toBe('/auth/signin')
    }
  )
})
