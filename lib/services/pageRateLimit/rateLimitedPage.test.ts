import fs from 'fs'
import path from 'path'

import { RATE_LIMITED_PAGE_TOKENS, getRateLimitedPage } from './rateLimitedPage'

const css = fs.readFileSync(
  path.join(process.cwd(), 'app/globals.css'),
  'utf-8'
)
// The token blocks start at the line start; `.dark` follows `:root`.
const darkStart = css.indexOf('\n.dark {')
const blocks = {
  light: css.slice(css.indexOf('\n:root {'), darkStart),
  dark: css.slice(darkStart)
}

const page = (overrides = {}) =>
  getRateLimitedPage({
    retryAfterSeconds: 600,
    path: '/@ada@example.com?tab=replies',
    embedded: false,
    nonce: 'nonce-value',
    ...overrides
  })

describe('getRateLimitedPage', () => {
  it.each(['light', 'dark'] as const)(
    'uses the %s tokens of globals.css',
    (theme) => {
      expect(darkStart).toBeGreaterThan(0)
      for (const [name, value] of Object.entries(
        RATE_LIMITED_PAGE_TOKENS[theme]
      )) {
        expect(blocks[theme]).toContain(`\n  ${name}: ${value};`)
      }
    }
  )

  it('leaves out of the dark set only tokens dark does not change', () => {
    const { light, dark } = RATE_LIMITED_PAGE_TOKENS
    for (const [name, value] of Object.entries(light)) {
      if (name in dark || !value.startsWith('hsl')) continue
      expect(blocks.dark).toContain(`\n  ${name}: ${value};`)
    }
  })

  it('says what the 429 in error-page.tsx says', () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), 'lib/components/error-page.tsx'),
      'utf-8'
    )
    const content = source.slice(source.indexOf("'429': {"))
    for (const [field, tag] of [
      ['reason', 'div class="reason"'],
      ['num', 'div class="code"'],
      ['title', 'h1'],
      ['meta', 'div class="meta"']
    ]) {
      const text = content.match(new RegExp(`\\b${field}: '([^']+)'`))?.[1]
      expect(text).toBeTruthy()
      expect(page()).toContain(`<${tag}>${text}</`)
    }
  })

  it.each([
    [600, 'Try again in 10 minutes'],
    [541, 'Try again in 10 minutes'],
    [61, 'Try again in 2 minutes'],
    [60, 'Try again in 1 minute,'],
    [1, 'Try again in 1 minute,']
  ])('with %i seconds left says "%s"', (retryAfterSeconds, text) => {
    expect(page({ retryAfterSeconds })).toContain(text)
  })

  it('links to sign-in and back to the page', () => {
    expect(page()).toContain(
      'href="/auth/signin?redirectBack=%2F%40ada%40example.com%3Ftab%3Dreplies"'
    )
  })

  it('opens sign-in outside the frame of an embed', () => {
    expect(page({ embedded: true })).toContain(
      'href="/auth/signin" target="_blank"'
    )
  })

  it('cannot be broken out of through the path', () => {
    const html = page({ path: '/@ada?q="><script>alert(1)</script>' })
    expect(html).not.toContain('<script>alert')
    expect(html).not.toContain('"><')
  })

  it('tags the theme script with the nonce, and sends none without one', () => {
    expect(page()).toContain('<script nonce="nonce-value">')
    expect(page({ nonce: null })).not.toContain('<script')
  })
})
