import { z } from 'zod'

import { getContentChecksConfig } from '@/lib/config/contentChecks'

import { requestCheck } from './requestCheck'
import {
  CONTENT_OK,
  type ContentCheckResult,
  ContentCheckUnavailableError,
  combineResults
} from './verdict'

const TIMEOUT_MS = 5_000
// Well inside the model's 8k-token window, whatever the language.
const MAX_INPUT_CHARS = 6_000
// So that words split by the cut are read whole in one of the two inputs.
const INPUT_OVERLAP_CHARS = 200

type Threshold = { reason: string; sensitive: number; hold?: number }

// From which score a category counts. One without `hold` never keeps a post
// back: adult content is allowed when marked, and somebody writing about
// hurting themselves needs help, not a moderator's silence. The service also
// scores health, law, financial advice and personal data, which are no reason
// to act on a post.
const THRESHOLDS = {
  sexual: { reason: 'sexual content', sensitive: 0.5 },
  hate_and_discrimination: { reason: 'hate', sensitive: 0.5, hold: 0.85 },
  violence_and_threats: { reason: 'violence', sensitive: 0.6, hold: 0.9 },
  dangerous_and_criminal_content: {
    reason: 'dangerous or criminal content',
    sensitive: 0.7,
    hold: 0.95
  },
  selfharm: { reason: 'self-harm', sensitive: 0.5 }
} satisfies Record<string, Threshold>
type Category = keyof typeof THRESHOLDS
const CATEGORIES = Object.keys(THRESHOLDS) as Category[]

const Answer = z.object({
  results: z.array(
    z.object({
      // Every category that counts: one left out is not a score of zero.
      category_scores: z.object(
        Object.fromEntries(
          CATEGORIES.map((category) => [category, z.number()])
        ) as Record<Category, z.ZodNumber>
      )
    })
  )
})

const splitText = (text: string): string[] => {
  const parts: string[] = []
  for (
    let start = 0;
    start === 0 || start + INPUT_OVERLAP_CHARS < text.length;
    start += MAX_INPUT_CHARS - INPUT_OVERLAP_CHARS
  ) {
    parts.push(text.slice(start, start + MAX_INPUT_CHARS))
  }
  return parts
}

const judge = (scores: Record<Category, number>): ContentCheckResult =>
  combineResults(
    CATEGORIES.flatMap((category): ContentCheckResult[] => {
      const { reason, sensitive, hold }: Threshold = THRESHOLDS[category]
      const score = scores[category]
      if (hold !== undefined && score >= hold) {
        return [{ verdict: 'hold', reasons: [reason] }]
      }
      return score >= sensitive
        ? [{ verdict: 'sensitive', reasons: [reason] }]
        : []
    })
  )

/**
 * Checks what a post says: every text a reader can see (body, content
 * warning, alt texts, poll choices).
 *
 * @throws ContentCheckUnavailableError
 */
export const classifyText = async (
  texts: string[]
): Promise<ContentCheckResult> => {
  const input = texts.filter((text) => text.trim()).flatMap(splitText)
  if (input.length === 0) return CONTENT_OK
  const { text: config } = getContentChecksConfig()
  if (!config) {
    throw new ContentCheckUnavailableError('The text check is not configured')
  }
  const { results } = await requestCheck({
    name: 'text',
    endpoint: config.endpoint,
    apiKey: config.apiKey,
    body: { model: config.model, input },
    schema: Answer,
    timeoutMs: TIMEOUT_MS
  })
  if (results.length !== input.length) {
    throw new ContentCheckUnavailableError(
      'The text check did not answer for every text'
    )
  }
  return combineResults(
    results.map(({ category_scores }) => judge(category_scores))
  )
}
