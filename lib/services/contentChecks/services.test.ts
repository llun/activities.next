import { safeRemoteFetch } from '@/lib/utils/safeRemoteFetch'

import { classifyImage } from './classifyImage'
import { classifyText } from './classifyText'
import { findKnownFiles, hashFile } from './knownFiles'
import {
  NO_SCORES,
  checkServices,
  createPng,
  fetchChecks,
  requestsTo,
  stubCheckServices
} from './testing/checkServices'
import { ContentCheckUnavailableError, combineResults } from './verdict'

vi.mock('@/lib/utils/safeRemoteFetch', () => ({ safeRemoteFetch: vi.fn() }))

const respondWith = (body: unknown, statusCode = 200) =>
  vi.mocked(safeRemoteFetch).mockResolvedValueOnce({
    statusCode,
    headers: {},
    body: typeof body === 'string' ? body : JSON.stringify(body),
    url: 'https://service.test'
  } as never)

const scores = (category_scores: Record<string, number>) => ({
  results: [{ category_scores: { ...NO_SCORES, ...category_scores } }]
})

const visionAnswer = (content: string | null) => ({
  choices: [{ message: { content } }]
})

describe('content check services', () => {
  beforeEach(() => {
    checkServices.reset()
    stubCheckServices()
    vi.mocked(safeRemoteFetch).mockReset()
    vi.mocked(safeRemoteFetch).mockImplementation(fetchChecks as never)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('combines findings into the strictest one', () => {
    expect(combineResults([])).toEqual({ verdict: 'ok', reasons: [] })
    expect(
      combineResults([
        { verdict: 'hold', reasons: ['hate'] },
        { verdict: 'sensitive', reasons: ['blood', 'hate'] }
      ])
    ).toEqual({ verdict: 'hold', reasons: ['hate', 'blood'] })
  })

  describe('text', () => {
    it.each([
      [{ hate_and_discrimination: 0.4 }, 'ok', []],
      [{ hate_and_discrimination: 0.6 }, 'sensitive', ['hate']],
      [{ hate_and_discrimination: 0.9 }, 'hold', ['hate']],
      // Never a reason to keep a post back.
      [
        { selfharm: 1, sexual: 1 },
        'sensitive',
        ['sexual content', 'self-harm']
      ],
      [{ health: 1, financial: 1, pii: 1 }, 'ok', []]
    ])('turns %j into %s', async (categories, verdict, reasons) => {
      respondWith(scores(categories))
      await expect(classifyText(['hello'])).resolves.toEqual({
        verdict,
        reasons
      })
    })

    it('asks nothing when there is nothing to read', async () => {
      await expect(classifyText(['', '  '])).resolves.toMatchObject({
        verdict: 'ok'
      })
      expect(safeRemoteFetch).not.toHaveBeenCalled()
    })

    it('sends a long text whole, in parts that overlap', async () => {
      const text = Array.from({ length: 3_000 }, (_, i) => `w${i}`).join(' ')
      await classifyText([text])
      const { input } = JSON.parse(requestsTo('text')[0].body)
      expect(input.length).toBeGreaterThan(1)
      for (let index = 0; index < 3_000; index++) {
        expect(
          input.some((part: string) => ` ${part} `.includes(` w${index} `))
        ).toBe(true)
      }
    })

    it.each([
      ['an error status', {}, 500],
      ['no JSON', 'oops', 200],
      ['another shape', { ok: true }, 200],
      ['too few results', { results: [] }, 200],
      [
        'a missing category',
        { results: [{ category_scores: { sexual: 0 } }] },
        200
      ]
    ])('is unavailable after %s', async (_, body, status) => {
      respondWith(body, status)
      await expect(classifyText(['hello'])).rejects.toThrow(
        ContentCheckUnavailableError
      )
    })

    it('is unavailable when unreachable or not configured', async () => {
      vi.mocked(safeRemoteFetch).mockRejectedValueOnce(new Error('timeout'))
      await expect(classifyText(['hello'])).rejects.toThrow(
        ContentCheckUnavailableError
      )
      vi.stubEnv('ACTIVITIES_CONTENT_CHECK_TEXT_API_KEY', '')
      await expect(classifyText(['hello'])).rejects.toThrow(
        ContentCheckUnavailableError
      )
    })

    it('does not follow a redirect to another host', async () => {
      await classifyText(['hello'])
      expect(safeRemoteFetch).toHaveBeenCalledWith(
        expect.objectContaining({ allowCrossHostRedirects: false })
      )
    })
  })

  describe('image', () => {
    it('reads the answer out of a code fence', async () => {
      checkServices.image = 'sensitive'
      await expect(
        classifyImage(await createPng(), 'image/png')
      ).resolves.toEqual({ verdict: 'sensitive', reasons: ['gore'] })
    })

    it.each([
      ['an empty answer', visionAnswer(null), 200],
      ['a refusal in words', visionAnswer("I can't help with that."), 200],
      ['an unknown verdict', visionAnswer('{"verdict":"fine"}'), 200],
      ['a filter of the provider', {}, 400],
      ['an image it cannot take', {}, 422]
    ])('holds an image after %s', async (_, body, status) => {
      respondWith(body, status)
      await expect(
        classifyImage(await createPng(), 'image/png')
      ).resolves.toMatchObject({ verdict: 'hold' })
    })

    it.each([
      ['an error status', {}, 500],
      ['too many requests', {}, 429],
      ['a wrong key', {}, 401],
      ['no JSON', 'oops', 200]
    ])('is unavailable after %s', async (_, body, status) => {
      respondWith(body, status)
      await expect(
        classifyImage(await createPng(), 'image/png')
      ).rejects.toThrow(ContentCheckUnavailableError)
    })

    it('is unavailable when not configured', async () => {
      vi.stubEnv('ACTIVITIES_CONTENT_CHECK_IMAGE_MODEL', '')
      await expect(
        classifyImage(await createPng(), 'image/png')
      ).rejects.toThrow(ContentCheckUnavailableError)
    })
  })

  describe('known files', () => {
    const abc = {
      md5: '900150983cd24fb0d6963f7d28e17f72',
      sha1: 'a9993e364706816aba3e25717850c26c9cd0d89d',
      sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    }

    it('hashes a file the same however it comes', async () => {
      const bytes = Buffer.from('abc')
      await expect(hashFile(bytes)).resolves.toEqual(abc)
      await expect(hashFile(new Blob(['abc']))).resolves.toEqual(abc)
      await expect(
        hashFile(
          (async function* () {
            yield bytes.subarray(0, 1)
            yield bytes.subarray(1)
          })()
        )
      ).resolves.toEqual(abc)
    })

    it('answers with the hashes that are on the list, and sends no file', async () => {
      const other = { ...abc, sha256: 'other' }
      respondWith({ matches: [false, true] })
      await expect(findKnownFiles([abc, other])).resolves.toEqual([other])
      expect(
        JSON.parse(vi.mocked(safeRemoteFetch).mock.calls[0][0].body as string)
      ).toEqual({ hashes: [abc, other] })
    })

    it('is unavailable after too few answers or when not configured', async () => {
      respondWith({ matches: [false] })
      await expect(findKnownFiles([abc, abc])).rejects.toThrow(
        ContentCheckUnavailableError
      )
      vi.stubEnv('ACTIVITIES_CONTENT_CHECK_HASH_API_KEY', '')
      await expect(findKnownFiles([abc])).rejects.toThrow(
        ContentCheckUnavailableError
      )
    })
  })
})
