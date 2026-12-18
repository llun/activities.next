import type { Database } from '@/lib/database/types'
import {
  type SuggestionAccuracyReport,
  type SuggestionOutcome,
  classifySuggestionOutcome,
  summarizeSuggestionOutcomes
} from '@/lib/services/gallery/suggestionAccuracy'

/** Rows read per query; each outcome kept is small, the JSON blobs are not. */
export const SUGGESTION_ACCURACY_BATCH = 500

interface Params {
  database: Database
  /** The signed-in owner: only this actor's own photos are read. */
  owner: { id: string }
}

/**
 * Gallery → Suggestions for the owner: every photo of theirs with stored
 * suggestions and a saved subject, scored against their confidence floor.
 * Owner-only by construction: the read is scoped to `owner.id`, and there is
 * no viewer form of it.
 */
export const getGallerySuggestionAccuracy = async ({
  database,
  owner
}: Params): Promise<SuggestionAccuracyReport> => {
  const settings = await database.getGallerySettings({ actorId: owner.id })
  const thresholdPercent = settings.subjectConfidenceThreshold
  const outcomes: SuggestionOutcome[] = []
  let afterId: string | null = null
  for (;;) {
    const rows = await database.getSavedSubjectSuggestions({
      actorId: owner.id,
      afterId,
      limit: SUGGESTION_ACCURACY_BATCH
    })
    for (const row of rows) {
      const outcome = classifySuggestionOutcome(row, thresholdPercent)
      if (outcome) outcomes.push(outcome)
    }
    // A page shorter than the batch is the last one.
    const last = rows.at(-1)
    if (!last || rows.length < SUGGESTION_ACCURACY_BATCH) break
    afterId = last.id
  }
  return summarizeSuggestionOutcomes(outcomes, thresholdPercent)
}
