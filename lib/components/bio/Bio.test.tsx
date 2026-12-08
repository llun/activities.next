/**
 * @vitest-environment jsdom
 */
import { render } from '@testing-library/react'

import { sanitizeHtmlWithEmojis } from '@/lib/utils/text/processStatusText'

import { Bio } from './Bio'

describe('Bio', () => {
  it('renders sanitized HTML links in summary', () => {
    const { container } = render(
      <Bio
        summary={sanitizeHtmlWithEmojis(
          '<p>Visit <a href="https://example.com">website</a></p>'
        )}
      />
    )
    const link = container.querySelector('a')
    expect(link).not.toBeNull()
    expect(link?.getAttribute('href')).toBe('https://example.com')
    expect(link?.getAttribute('target')).toBe('_blank')
    expect(link?.textContent).toBe('website')
  })

  it.each([
    [
      'tags',
      sanitizeHtmlWithEmojis('<p>Hello :blobcat: world</p>', [
        {
          type: 'emoji' as const,
          name: ':blobcat:',
          value: 'https://example.com/blobcat.png'
        }
      ]),
      'https://example.com/blobcat.png',
      ':blobcat:'
    ],
    [
      'emojis',
      sanitizeHtmlWithEmojis('<p>Hello :partyblob:</p>', [
        {
          type: 'emoji' as const,
          name: ':partyblob:',
          value: 'https://example.com/partyblob.png'
        }
      ]),
      'https://example.com/partyblob.png',
      ':partyblob:'
    ]
  ])(
    'renders server-sanitized custom emoji images converted from %s',
    (_input, summary, src, alt) => {
      const { container } = render(<Bio summary={summary} />)
      const img = container.querySelector('img')
      expect(img?.getAttribute('src')).toBe(src)
      expect(img?.getAttribute('alt')).toBe(alt)
    }
  )
})
