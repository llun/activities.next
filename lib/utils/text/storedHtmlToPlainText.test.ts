import { pollHtmlToBlueskyPlainText } from './storedHtmlToPlainText'

const MASTODON_MENTION_HTML =
  '<p>Hi <span class="h-card"><a href="https://mastodon.social/@bob" class="u-url mention">@<span>bob</span></a></span> there</p>'

describe('pollHtmlToBlueskyPlainText (the Bluesky copy)', () => {
  it('keeps the visible text of a remote mention link', () => {
    expect(pollHtmlToBlueskyPlainText(MASTODON_MENTION_HTML)).toBe(
      'Hi @bob there'
    )
  })

  it('walks a large post in linear time', () => {
    const html = `<p>${'a b <br>'.repeat(50_000)}</p>`
    const started = performance.now()
    const text = pollHtmlToBlueskyPlainText(html)
    expect(performance.now() - started).toBeLessThan(1000)
    expect(text.split('\n')).toHaveLength(50_000)
  })
})
