/** @vitest-environment jsdom */
import fs from 'fs'
import path from 'path'

// public/embed.js is served as it is, so it is read and run here the way a
// third-party page runs it: as a classic script with document.currentScript.
const SOURCE = fs.readFileSync(
  path.join(process.cwd(), 'public', 'embed.js'),
  'utf8'
)
const ORIGIN = 'https://llun.test'

const runScript = (src = `${ORIGIN}/embed.js`) => {
  Object.defineProperty(document, 'currentScript', {
    configurable: true,
    value: { src }
  })
  new Function(SOURCE)()
}

const quote = (embedUrl: string) =>
  `<blockquote class="activities-embed" data-embed-url="${embedUrl}"><a href="${ORIGIN}/@test1/1">Post by Test One</a></blockquote>`

const postHeight = (
  height: unknown,
  { origin = ORIGIN, source }: { origin?: string; source: Window | null }
) =>
  window.dispatchEvent(
    new MessageEvent('message', {
      origin,
      source,
      data: { type: 'activities-embed:height', height }
    })
  )

describe('public/embed.js', () => {
  beforeEach(() => {
    for (const key of Object.keys(window)) {
      if (key.startsWith('__activitiesEmbeds:')) {
        delete (window as unknown as Record<string, unknown>)[key]
      }
    }
    document.body.innerHTML = ''
  })

  it('replaces a card on its own origin with a sandboxed frame', () => {
    document.body.innerHTML = quote(`${ORIGIN}/embed/@test1/1`)
    runScript()

    expect(document.querySelector('blockquote')).toBeNull()
    const frame = document.querySelector('iframe')
    expect(frame?.src).toBe(`${ORIGIN}/embed/@test1/1`)
    expect(frame?.title).toBe('Post by Test One')
    expect(frame?.getAttribute('sandbox')).toBe(
      'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox'
    )
    expect(frame?.height).toBe('320')
  })

  it.each([
    { description: 'another origin', url: 'https://evil.test/embed/@x/1' },
    { description: 'a non-embed path', url: `${ORIGIN}/@test1/1` },
    { description: 'a javascript: URL', url: 'javascript:alert(1)' }
  ])('leaves a card on $description alone', ({ url }) => {
    document.body.innerHTML = quote(url)
    runScript()

    expect(document.querySelector('blockquote')).not.toBeNull()
    expect(document.querySelector('iframe')).toBeNull()
  })

  it('sizes the frame only from its own window on the script origin', () => {
    document.body.innerHTML = `${quote(`${ORIGIN}/embed/@test1/1`)}<iframe id="other"></iframe>`
    runScript()
    const frame = document.querySelector<HTMLIFrameElement>(
      'iframe.activities-embed'
    )!
    const other = document.querySelector<HTMLIFrameElement>('#other')!
    expect(frame.contentWindow).not.toBeNull()

    postHeight(480, {
      origin: 'https://evil.test',
      source: frame.contentWindow
    })
    expect(frame.height).toBe('320')

    postHeight(480, { source: other.contentWindow })
    expect(frame.height).toBe('320')

    postHeight('not a number', { source: frame.contentWindow })
    expect(frame.height).toBe('320')

    postHeight(480.2, { source: frame.contentWindow })
    expect(frame.height).toBe('481')

    postHeight(99999, { source: frame.contentWindow })
    expect(frame.height).toBe('4000')
  })

  it('listens once when the script is included twice', () => {
    const addEventListener = vi.spyOn(window, 'addEventListener')
    runScript()
    runScript()

    expect(
      addEventListener.mock.calls.filter(([type]) => type === 'message')
    ).toHaveLength(1)
    addEventListener.mockRestore()
  })
})
