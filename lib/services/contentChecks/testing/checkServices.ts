import sharp from 'sharp'
import { vi } from 'vitest'

// Stand-ins for the three check services, behind the one function that reaches
// them. A test file mocks `@/lib/utils/safeRemoteFetch` with `fetchChecks`.

type Verdict = 'ok' | 'sensitive' | 'hold' | 'down'

export const checkServices = {
  text: 'ok' as Verdict,
  image: 'ok' as Verdict,
  /** Whether every file is on the list; 'down' when the list does not answer. */
  file: 'unknown' as 'unknown' | 'known' | 'down',
  requests: [] as { url: string; body: string }[],
  reset() {
    this.text = 'ok'
    this.image = 'ok'
    this.file = 'unknown'
    this.requests = []
  }
}

/** The categories the text check has to answer for. */
export const NO_SCORES = {
  sexual: 0,
  hate_and_discrimination: 0,
  violence_and_threats: 0,
  dangerous_and_criminal_content: 0,
  selfharm: 0
}

const SCORES = { ok: 0, sensitive: 0.7, hold: 0.99 }

const answer = (url: string, body: string): unknown => {
  if (url === 'https://text.test/') {
    if (checkServices.text === 'down') return null
    const score = SCORES[checkServices.text]
    return {
      results: (JSON.parse(body).input as string[]).map(() => ({
        category_scores: { ...NO_SCORES, violence_and_threats: score }
      }))
    }
  }
  if (url === 'https://image.test/') {
    const verdict = checkServices.image
    if (verdict === 'down') return null
    const content = JSON.stringify({ verdict, reasons: ['gore'] })
    return {
      choices: [{ message: { content: `\`\`\`json\n${content}\n\`\`\`` } }]
    }
  }
  if (url === 'https://hash.test/') {
    if (checkServices.file === 'down') return null
    return {
      matches: (JSON.parse(body).hashes as unknown[]).map(
        () => checkServices.file === 'known'
      )
    }
  }
  return null
}

export const fetchChecks = async ({
  url,
  body = ''
}: {
  url: string
  body?: string
}) => {
  const { href } = new URL(url)
  checkServices.requests.push({ url: href, body })
  const data = answer(href, body)
  return data
    ? { statusCode: 200, headers: {}, body: JSON.stringify(data), url: href }
    : { statusCode: 503, headers: {}, body: '', url: href }
}

export const stubCheckServices = () => {
  vi.stubEnv('ACTIVITIES_CONTENT_CHECK_TEXT_ENDPOINT', 'https://text.test')
  vi.stubEnv('ACTIVITIES_CONTENT_CHECK_TEXT_API_KEY', 'text-key')
  vi.stubEnv('ACTIVITIES_CONTENT_CHECK_IMAGE_ENDPOINT', 'https://image.test')
  vi.stubEnv('ACTIVITIES_CONTENT_CHECK_IMAGE_API_KEY', 'image-key')
  vi.stubEnv('ACTIVITIES_CONTENT_CHECK_IMAGE_MODEL', 'vision')
  vi.stubEnv('ACTIVITIES_CONTENT_CHECK_HASH_ENDPOINT', 'https://hash.test')
  vi.stubEnv('ACTIVITIES_CONTENT_CHECK_HASH_API_KEY', 'hash-key')
}

export const requestsTo = (service: 'text' | 'image' | 'hash') =>
  checkServices.requests.filter(({ url }) => url === `https://${service}.test/`)

export const createPng = async (): Promise<Buffer> =>
  sharp({
    create: { width: 8, height: 8, channels: 3, background: '#0cb2ff' }
  })
    .png()
    .toBuffer()
