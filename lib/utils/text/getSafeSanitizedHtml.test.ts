import { describe, expect, it } from 'vitest'

import { getSafeSanitizedHtml } from '@/lib/utils/text/getSafeSanitizedHtml'

describe('getSafeSanitizedHtml', () => {
  it('returns sanitizedHtml directly when it is a string', () => {
    expect(
      getSafeSanitizedHtml('<p>Hello <strong>world</strong></p>', 'raw')
    ).toBe('<p>Hello <strong>world</strong></p>')
  })

  it('preserves empty string sanitizedHtml without falling back to raw text', () => {
    expect(
      getSafeSanitizedHtml('', '<img src=x onerror=alert(1)><script>x</script>')
    ).toBe('')
  })

  it('escapes fallback text when sanitizedHtml is undefined', () => {
    const result = getSafeSanitizedHtml(
      undefined,
      '<img src=x onerror=alert(1)>Hello & <script>evil()</script>'
    )
    expect(result).not.toContain('<img')
    expect(result).not.toContain('<script')
    expect(result).toContain('Hello &amp;')
  })

  it('escapes angle brackets in plain text fallback', () => {
    expect(getSafeSanitizedHtml(undefined, '2 < 3 & 4 > 1')).toBe(
      '2 &lt; 3 &amp; 4 &gt; 1'
    )
  })

  it('returns empty string when both inputs are missing', () => {
    expect(getSafeSanitizedHtml(undefined, undefined)).toBe('')
    expect(getSafeSanitizedHtml(undefined, '')).toBe('')
  })
})
