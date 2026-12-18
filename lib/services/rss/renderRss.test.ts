/**
 * @vitest-environment jsdom
 */
import { type RssItem, renderRss } from './renderRss'
import { cdata, escapeXml, toRfc822Date } from './xml'

const parse = (xml: string) => {
  const document = new DOMParser().parseFromString(xml, 'application/xml')
  expect(document.getElementsByTagName('parsererror')).toHaveLength(0)
  return document
}

const item = (overrides: Partial<RssItem> = {}): RssItem => ({
  guid: 'https://llun.social/@river/1',
  link: 'https://llun.social/@river/1',
  pubDate: Date.UTC(2026, 11, 18, 10, 0, 0),
  descriptionHtml: '<p>Hello</p>',
  media: [],
  categories: [],
  ...overrides
})

const channel = {
  title: 'River',
  description: 'Public posts from @river@llun.social',
  link: 'https://llun.social/@river',
  selfUrl: 'https://llun.social/@river.rss'
}

describe('xml helpers', () => {
  it('escapes markup characters', () => {
    expect(escapeXml(`<a href="x">&'`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;&amp;&apos;'
    )
  })

  it('splits a CDATA terminator across two sections', () => {
    expect(cdata('a]]>b')).toBe('<![CDATA[a]]]]><![CDATA[>b]]>')
  })

  it('drops characters XML cannot carry', () => {
    expect(escapeXml('a\u0000b\u0008c\uFFFEd\uD800e')).toBe('abcde')
    expect(escapeXml('tab\tnew\nline 😀')).toBe('tab\tnew\nline 😀')
  })

  it('formats RFC 822 dates', () => {
    expect(toRfc822Date(Date.UTC(2026, 11, 18, 10, 0, 0))).toBe(
      'Fri, 18 Dec 2026 10:00:00 GMT'
    )
  })
})

describe('renderRss', () => {
  it('renders a well-formed RSS 2.0 channel', () => {
    const document = parse(
      renderRss(channel, [
        item({
          categories: ['birds'],
          media: [
            {
              url: 'https://llun.social/api/v1/files/a.jpg',
              type: 'image/jpeg',
              medium: 'image',
              description: 'A heron',
              width: 640,
              height: 480,
              adult: false
            }
          ]
        })
      ])
    )

    expect(document.documentElement.getAttribute('version')).toBe('2.0')
    expect(document.querySelector('channel > title')?.textContent).toBe('River')
    expect(document.querySelector('channel > lastBuildDate')?.textContent).toBe(
      'Fri, 18 Dec 2026 10:00:00 GMT'
    )
    const entry = document.querySelector('item')
    expect(entry?.querySelector('guid')?.textContent).toBe(
      'https://llun.social/@river/1'
    )
    expect(entry?.querySelector('category')?.textContent).toBe('birds')
    const media = entry?.getElementsByTagName('media:content')[0]
    expect(media?.getAttribute('url')).toBe(
      'https://llun.social/api/v1/files/a.jpg'
    )
    expect(media?.getAttribute('medium')).toBe('image')
    expect(
      media?.getElementsByTagName('media:description')[0]?.textContent
    ).toBe('A heron')
    expect(media?.getElementsByTagName('media:rating')[0]?.textContent).toBe(
      'nonadult'
    )
  })

  it('keeps `<`, `&` and `]]>` in every field as text', () => {
    const hostile = 'Fish & <chips> ]]> <script>x</script>'
    const document = parse(
      renderRss({ ...channel, title: hostile, description: hostile }, [
        item({
          title: hostile,
          descriptionHtml: `<p>${hostile}</p>`,
          categories: [hostile],
          media: [
            {
              url: 'https://llun.social/a.jpg?x=1&y=<2>',
              type: 'image/jpeg',
              medium: 'image',
              description: hostile,
              adult: true
            }
          ]
        })
      ])
    )

    expect(document.querySelector('channel > title')?.textContent).toBe(hostile)
    expect(document.querySelector('channel > description')?.textContent).toBe(
      hostile
    )
    const entry = document.querySelector('item')
    expect(entry?.querySelector('title')?.textContent).toBe(hostile)
    expect(entry?.querySelector('description')?.textContent).toBe(
      `<p>${hostile}</p>`
    )
    expect(entry?.querySelector('category')?.textContent).toBe(hostile)
    expect(
      entry?.getElementsByTagName('media:content')[0]?.getAttribute('url')
    ).toBe('https://llun.social/a.jpg?x=1&y=<2>')
    expect(entry?.getElementsByTagName('media:rating')[0]?.textContent).toBe(
      'adult'
    )
    // No element came out of the text.
    expect(document.getElementsByTagName('script')).toHaveLength(0)
    expect(document.getElementsByTagName('chips')).toHaveLength(0)
  })

  it('renders an empty channel with no lastBuildDate', () => {
    const document = parse(renderRss(channel, []))
    expect(document.querySelectorAll('item')).toHaveLength(0)
    expect(document.querySelector('lastBuildDate')).toBeNull()
  })
})
