import { NextRequest } from 'next/server'

import { getDatabase } from '@/lib/database'
import { getTestSQLDatabase } from '@/lib/database/testUtils'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { TEST_DOMAIN } from '@/lib/stub/const'
import { seedDatabase } from '@/lib/stub/database'

import { POST } from './route'

vi.mock('@/lib/services/auth/getSession')
vi.mock('@/lib/database', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/database')>('@/lib/database')
  return {
    ...actual,
    getDatabase: vi.fn()
  }
})

describe('POST /api/v1/preview', () => {
  const database = getTestSQLDatabase()

  beforeAll(async () => {
    await database.migrate()
    await seedDatabase(database)
    await database.createCustomEmoji({
      shortcode: 'blobcat',
      url: `https://${TEST_DOMAIN}/emojis/blobcat.png`,
      staticUrl: `https://${TEST_DOMAIN}/emojis/blobcat.png`,
      visibleInPicker: true
    })
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getDatabase).mockReturnValue(database)
    vi.mocked(getServerAuthSession).mockResolvedValue({
      user: {
        email: 'test1@llun.test'
      },
      expires: ''
    })
  })

  const makeRequest = (body: unknown) =>
    new NextRequest(`https://${TEST_DOMAIN}/api/v1/preview`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: `https://${TEST_DOMAIN}`
      },
      body: JSON.stringify(body)
    })

  it('redirects unauthenticated requests to signin', async () => {
    vi.mocked(getServerAuthSession).mockResolvedValueOnce(null)
    const req = makeRequest({ type: 'status', text: 'hello' })

    const res = await POST(req, { params: Promise.resolve({}) })
    expect(res.status).toBe(307)
  })

  it('returns 400 on invalid payload', async () => {
    const req = makeRequest({ type: 'unknown' })

    const res = await POST(req, { params: Promise.resolve({}) })
    expect(res.status).toBe(400)
  })

  it('renders status markdown, custom emojis, and strips XSS', async () => {
    const req = makeRequest({
      type: 'status',
      text: '**bold** :blobcat: <script>alert(1)</script><img src="x" onerror="alert(2)">'
    })

    const res = await POST(req, { params: Promise.resolve({}) })
    expect(res.status).toBe(200)
    const data = (await res.json()) as { html: string }
    expect(data.html).toContain('<strong>bold</strong>')
    expect(data.html).toContain(
      `src="https://${TEST_DOMAIN}/emojis/blobcat.png"`
    )
    expect(data.html).toContain('alt=":blobcat:"')
    expect(data.html).not.toContain('<script')
    expect(data.html).not.toContain('onerror')
  })

  it('renders profile summary and fields with custom emojis and strips XSS', async () => {
    const req = makeRequest({
      type: 'profile',
      summary: '<p>Hi :blobcat:</p><script>window.pwned=1</script>',
      fields: [
        { name: 'Site', value: 'https://example.com' },
        { name: 'Mood', value: 'happy :blobcat: <script>bad()</script>' }
      ]
    })

    const res = await POST(req, { params: Promise.resolve({}) })
    expect(res.status).toBe(200)
    const data = (await res.json()) as {
      summaryHtml: string
      fields: Array<{ name: string; value: string }>
    }
    expect(data.summaryHtml).toContain(
      `src="https://${TEST_DOMAIN}/emojis/blobcat.png"`
    )
    expect(data.summaryHtml).not.toContain('<script')
    expect(data.fields).toHaveLength(2)
    expect(data.fields[0].value).toContain('href="https://example.com"')
    expect(data.fields[1].value).toContain(
      `src="https://${TEST_DOMAIN}/emojis/blobcat.png"`
    )
    expect(data.fields[1].value).not.toContain('<script')
  })

  it('rejects status text exceeding the server posts.maxCharacters preview cap with 422', async () => {
    const req = makeRequest({
      type: 'status',
      text: 'a'.repeat(5_000)
    })

    const res = await POST(req, { params: Promise.resolve({}) })
    expect(res.status).toBe(422)
    const data = (await res.json()) as { error: string }
    expect(data.error).toContain('maximum length')
  })

  it('caches custom emojis across preview requests on the same database', async () => {
    const spy = vi.spyOn(database, 'getCustomEmojis')
    try {
      const res1 = await POST(
        makeRequest({ type: 'status', text: 'first :blobcat:' }),
        { params: Promise.resolve({}) }
      )
      const res2 = await POST(
        makeRequest({ type: 'status', text: 'second :blobcat:' }),
        { params: Promise.resolve({}) }
      )

      expect(res1.status).toBe(200)
      expect(res2.status).toBe(200)
      // At most 1 DB call (0 if already populated by earlier test in this suite)
      expect(spy.mock.calls.length).toBeLessThanOrEqual(1)
    } finally {
      spy.mockRestore()
    }
  })
  it('renders without custom emojis when loading them fails, and does not cache the failure', async () => {
    // A distinct database object, so the per-database emoji cache starts empty.
    const flaky = Object.create(database) as typeof database
    flaky.getCustomEmojis = vi
      .fn()
      .mockRejectedValueOnce(new Error('database down'))
      .mockImplementation(() => database.getCustomEmojis())
    vi.mocked(getDatabase).mockReturnValue(flaky)

    const failed = await POST(
      makeRequest({ type: 'status', text: 'hi :blobcat:' }),
      { params: Promise.resolve({}) }
    )
    expect(failed.status).toBe(200)
    expect((await failed.json()).html).not.toContain('<img')

    const recovered = await POST(
      makeRequest({ type: 'status', text: 'hi :blobcat:' }),
      { params: Promise.resolve({}) }
    )
    expect((await recovered.json()).html).toContain('blobcat.png')
    expect(flaky.getCustomEmojis).toHaveBeenCalledTimes(2)
  })
})
