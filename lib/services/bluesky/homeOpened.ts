// The Bluesky Home timeline is pulled in only while its owner uses Home here:
// after BLUESKY_HOME_IDLE_MS without opening Home, the sync sweep stops
// reading it (notifications, the owner's own posts and profile keep syncing),
// and opening Home again pulls the newest posts at once.
import type { BlueskyAccount } from '@/lib/database/domains/blueskyAccount/types'
import type { Database } from '@/lib/database/types'
import { SYNC_BLUESKY_HOME_JOB_NAME } from '@/lib/jobs/names'
import { getQueue } from '@/lib/services/queue'
import type { Actor } from '@/lib/types/domain/actor'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { BLUESKY_SYNC_INTERVAL_MS } from './syncSweep'

export const BLUESKY_HOME_IDLE_MS = 7 * 24 * 60 * 60 * 1000
// Opening Home is written down at most this often, so reading Home costs no
// write on every page.
export const BLUESKY_HOME_OPENED_WRITE_INTERVAL_MS = 60 * 60 * 1000

/** Whether the account's Home has gone unopened long enough to stop syncing. */
export const isBlueskyHomeIdle = (
  account: Pick<BlueskyAccount, 'homeOpenedAt'>,
  now = Date.now()
): boolean =>
  account.homeOpenedAt !== null &&
  now - account.homeOpenedAt >= BLUESKY_HOME_IDLE_MS

/**
 * Notes that `actor` opened Home (the web page, or a client reading the home
 * timeline). When its Home sync had stopped, queues a sync now (a run that
 * was already in progress, paused, holds the actor's lock and makes it wait
 * for the next sweep instead). Never throws:
 * a failure only means the next opening tries again.
 */
export const noteBlueskyHomeOpened = async (
  database: Database,
  actor: Pick<Actor, 'id'>,
  now = Date.now()
): Promise<void> => {
  try {
    const account = await database.getBlueskyAccount({ actorId: actor.id })
    if (!account) return
    const ifBefore = now - BLUESKY_HOME_OPENED_WRITE_INTERVAL_MS
    if (account.homeOpenedAt !== null && account.homeOpenedAt >= ifBefore) {
      return
    }
    const idle = isBlueskyHomeIdle(account, now)
    const written = await database.setBlueskyHomeOpenedAt({
      actorId: actor.id,
      openedAt: now,
      ifBefore
    })
    // Another request wrote it first and queued the catch-up itself.
    if (!written || !idle) return
    const queue = getQueue()
    // A queue that runs jobs inline would hold this Home request for a whole
    // sync: the sweep picks Home up again within one interval instead.
    if (queue.runsInline) return
    await queue.publish({
      id: `bluesky-home-open:${actor.id}:${Math.floor(now / BLUESKY_SYNC_INTERVAL_MS)}`,
      name: SYNC_BLUESKY_HOME_JOB_NAME,
      data: { actorId: actor.id }
    })
  } catch (error) {
    logger.error({
      message: 'Could not note that Home was opened for Bluesky Home sync',
      actorId: actor.id,
      err: toLoggableError(error)
    })
  }
}
