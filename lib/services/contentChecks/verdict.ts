/**
 * What a content check decided:
 * - `ok`: nothing found;
 * - `sensitive`: may be posted, marked as sensitive;
 * - `hold`: a person has to look before anyone else sees it.
 */
export const CONTENT_VERDICTS = ['ok', 'sensitive', 'hold'] as const
export type ContentVerdict = (typeof CONTENT_VERDICTS)[number]

export type ContentCheckResult = {
  verdict: ContentVerdict
  // What was found, as short lowercase words ('violence'). Shown to moderators
  // and, for a held post, to its author.
  reasons: string[]
}

export const CONTENT_OK: ContentCheckResult = { verdict: 'ok', reasons: [] }

/** The strictest verdict, with everything that was found. */
export const combineResults = (
  results: ContentCheckResult[]
): ContentCheckResult => ({
  verdict:
    CONTENT_VERDICTS.findLast((verdict) =>
      results.some((result) => result.verdict === verdict)
    ) ?? 'ok',
  reasons: [...new Set(results.flatMap(({ reasons }) => reasons))]
})

/**
 * The check could not be made: its service is down, answered something
 * unusable, or is not configured. Never a reason to treat content as fine.
 */
export class ContentCheckUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ContentCheckUnavailableError'
  }
}
