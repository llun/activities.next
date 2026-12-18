import { absolutizeRelativeUrls } from './statusItem'

const BASE = 'https://feeds.test'

describe('absolutizeRelativeUrls', () => {
  it.each([
    [
      '<a href="/tags/birds" class="hashtag" rel="tag">#<span>birds</span></a>',
      '<a href="https://feeds.test/tags/birds" class="hashtag" rel="tag">#<span>birds</span></a>'
    ],
    ['<img src="/emoji/a.png">', '<img src="https://feeds.test/emoji/a.png">'],
    ["<a href='/tags/x'>x</a>", "<a href='https://feeds.test/tags/x'>x</a>"],
    ['<a href="tags/x">x</a>', '<a href="https://feeds.test/tags/x">x</a>'],
    [
      '<a href="/search?q=a&amp;b=c">x</a>',
      '<a href="https://feeds.test/search?q=a&amp;b=c">x</a>'
    ]
  ])('resolves %s against the feed base', (html, expected) => {
    expect(absolutizeRelativeUrls(html, BASE)).toBe(expected)
  })

  it.each([
    '<a href="https://elsewhere.example/tags/birds">x</a>',
    '<a href="http://elsewhere.example/">x</a>',
    '<a href="mailto:someone@example.com">x</a>',
    // Protocol-relative already names another origin.
    '<a href="//elsewhere.example/a">x</a>',
    '<a href="">x</a>',
    '<p>href="/not-an-attribute"</p>'
  ])('leaves %s alone', (html) => {
    expect(absolutizeRelativeUrls(html, BASE)).toBe(html)
  })
})
