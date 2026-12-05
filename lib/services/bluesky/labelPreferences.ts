import type { Database } from '@/lib/database/types'
import type { Actor } from '@/lib/types/domain/actor'
import {
  type BlueskyLabelPrefs,
  DEFAULT_BLUESKY_LABEL_PREFS
} from '@/lib/utils/blueskyLabels'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { getBlueskyAgent } from './agent'
import {
  consumeBlueskyViewerModerationRead,
  readBlueskyLabelPrefs
} from './viewerModeration'

/**
 * The label preferences of the viewer's linked Bluesky account, read live (at
 * most BLUESKY_VIEWER_READ_TIMEOUT_MS); Bluesky's defaults when the viewer has
 * none linked, Bluesky is slow or failing, or the viewer's reads are spent.
 */
export const getBlueskyLabelPrefsForViewer = async (
  database: Database,
  actor: Actor
): Promise<BlueskyLabelPrefs> => {
  try {
    const agent = await getBlueskyAgent(database, actor)
    if (!agent) return DEFAULT_BLUESKY_LABEL_PREFS
    if (
      !(await consumeBlueskyViewerModerationRead(
        database,
        actor.id,
        'label-preferences'
      ))
    ) {
      return DEFAULT_BLUESKY_LABEL_PREFS
    }
    return (await readBlueskyLabelPrefs(agent)) ?? DEFAULT_BLUESKY_LABEL_PREFS
  } catch (error) {
    logger.warn({
      message: 'Could not read Bluesky label preferences',
      err: toLoggableError(error)
    })
    return DEFAULT_BLUESKY_LABEL_PREFS
  }
}
