import type { Database } from '@/lib/database/types'
import type { Actor } from '@/lib/types/domain/actor'
import {
  type BlueskyLabelPrefs,
  DEFAULT_BLUESKY_LABEL_PREFS
} from '@/lib/utils/blueskyLabels'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { getBlueskyAgent } from './agent'
import { isBlueskyAllowed } from './policy'
import {
  consumeBlueskyViewerModerationRead,
  readBlueskyLabelPrefs
} from './viewerModeration'

export type BlueskyLabelPrefsAnswer = {
  prefs: BlueskyLabelPrefs
  // True when the prefs are Bluesky's defaults because the read could not run
  // or failed, a missing or ended session included: never cache those.
  fallback: boolean
}

const defaults = (fallback: boolean): BlueskyLabelPrefsAnswer => ({
  prefs: DEFAULT_BLUESKY_LABEL_PREFS,
  fallback
})

/**
 * The label preferences of the viewer's linked Bluesky account, read live (at
 * most BLUESKY_VIEWER_READ_TIMEOUT_MS); Bluesky's defaults, flagged as a
 * fallback, when there is no usable session, Bluesky is slow or failing, or the
 * viewer's reads are spent.
 */
export const getBlueskyLabelPrefsForViewer = async (
  database: Database,
  actor: Actor
): Promise<BlueskyLabelPrefsAnswer> => {
  if (!(await isBlueskyAllowed(database))) return defaults(true)
  try {
    const agent = await getBlueskyAgent(database, actor)
    // No agent is also a linked account whose session Bluesky ended: a
    // fallback, so the tab keeps its last real answer.
    if (!agent) return defaults(true)
    if (
      !(await consumeBlueskyViewerModerationRead(
        database,
        actor.id,
        'label-preferences'
      ))
    ) {
      return defaults(true)
    }
    const prefs = await readBlueskyLabelPrefs(agent)
    return prefs ? { prefs, fallback: false } : defaults(true)
  } catch (error) {
    logger.warn({
      message: 'Could not read Bluesky label preferences',
      err: toLoggableError(error)
    })
    return defaults(true)
  }
}
