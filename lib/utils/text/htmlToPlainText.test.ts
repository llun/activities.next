/** @vitest-size medium */
// One deep-nesting test takes ~2s, over the small-size limit
import { htmlToPlainText } from './htmlToPlainText'

describe('htmlToPlainText', () => {
  it.each([
    {
      description: 'decodes entities after stripping HTML tags',
      html: '<p>Tom &amp; Jerry &lt;run&gt; fast</p>',
      expected: 'Tom & Jerry <run> fast'
    },
    {
      description: 'separates adjacent block tags with spaces',
      html: '<p>Line one</p><p>Line two</p>',
      expected: 'Line one Line two'
    },
    {
      description: 'separates line breaks with spaces',
      html: '<p>Line one<br>Line two</p>',
      expected: 'Line one Line two'
    },
    {
      description: 'treats null input as empty text',
      html: null,
      expected: ''
    },
    {
      description: 'treats undefined input as empty text',
      html: undefined,
      expected: ''
    },
    {
      description: 'drops script and style contents',
      html: '<p>Hello</p><script>alert("x")</script><style>.hidden{display:none}</style>',
      expected: 'Hello'
    },
    {
      description: 'decodes entities exactly once',
      html: '<p>&amp;lt;b&amp;gt;</p>',
      expected: '&lt;b&gt;'
    },
    {
      description: 'decodes decimal and hex numeric entities',
      html: '<p>&#39;fast&#39; &#x41;&#66;</p>',
      expected: "'fast' AB"
    },
    {
      description: 'does not separate adjacent inline elements',
      html: '<a href="#">@<span>null</span></a>',
      expected: '@null'
    },
    {
      description: 'decodes common named HTML entities',
      html: '<p>hello&nbsp;&mdash;&nbsp;don&rsquo;t wait&hellip; &copy; 2026</p>',
      expected: 'hello — don’t wait… © 2026'
    },
    {
      description:
        'does not resolve Object.prototype property names as entities',
      html: '<p>&constructor; &toString; &hasOwnProperty;</p>',
      expected: '&constructor; &toString; &hasOwnProperty;'
    },
    {
      description: 'drops textarea, option, and noscript contents',
      html: '<p>Visible</p><textarea>draft</textarea><select><option>opt</option></select><noscript>nojs</noscript>',
      expected: 'Visible'
    }
  ])('$description', ({ html, expected }) => {
    expect(htmlToPlainText(html)).toBe(expected)
  })

  it('preserves custom emoji img alt text when preserveEmojiAlt is enabled', () => {
    const html =
      'Hello <img class="emoji" alt=":blobcat:" src="https://example.com/blobcat.png"> world <img alt="photo" src="https://example.com/photo.png">'

    expect(htmlToPlainText(html)).toBe('Hello world')
    expect(htmlToPlainText(html, { preserveEmojiAlt: true })).toBe(
      'Hello :blobcat: world'
    )
  })

  it('survives markup nested far deeper than the stack allows, keeping its text', () => {
    const depth = 50_000
    const html = `${'<div>'.repeat(depth)}deep bio${'</div>'.repeat(depth)}`

    expect(htmlToPlainText(html)).toBe('deep bio')
  })

  it('keeps text from tags past the nesting limit', () => {
    const depth = 25
    const html = `${'<div>'.repeat(depth)}<p>inner</p> outer${'</div>'.repeat(depth)}`

    expect(htmlToPlainText(html)).toBe('inner outer')
  })
})
