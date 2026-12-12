import { signInHref } from '@/lib/utils/signInHref'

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
