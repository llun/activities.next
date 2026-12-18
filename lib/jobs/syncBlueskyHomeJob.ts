import { z } from 'zod'

import { createJobHandle } from '@/lib/jobs/createJobHandle'
import { SYNC_BLUESKY_HOME_JOB_NAME } from '@/lib/jobs/names'
import { isBlueskyHomeIdle } from '@/lib/services/bluesky/homeOpened'
import { syncBlueskyHome } from '@/lib/services/bluesky/sync'
import {
  isActorConfirmationPending,
  isActorModerationBlocked
} from '@/lib/services/guards/accountState'
import { getEffectivePdsRepoStatus } from '@/lib/services/pds/effectiveStatus'
import { JobHandle } from '@/lib/services/queue/type'

const JobData = z.object({ actorId: z.string() })

// Published by the Bluesky sync sweep and right after an account is linked.
export const syncBlueskyHomeJob: JobHandle = createJobHandle(
  SYNC_BLUESKY_HOME_JOB_NAME,
  async (database, message) => {
    const parsed = JobData.safeParse(message.data)
    if (!parsed.success) return
    const actor = await database.getActorFromId({ id: parsed.data.actorId })
    // Unlinked (or the actor is gone) since the job was published, or the
    // actor may no longer act: listBlueskyAccountsToSync's rules, again.
    if (
      !actor ||
      isActorModerationBlocked(actor) ||
      isActorConfirmationPending(actor) ||
      actor.deletionStatus ||
      actor.account?.approvedAt == null
    ) {
      return
    }
    const account = await database.getBlueskyAccount({ actorId: actor.id })
    if (!account) return
    // A hosted account syncs only while its repo is effectively active: on,
    // and its owner and merged profile (blueskyAccount/owner.ts) may act.
    if (account.authType === 'hosted') {
      const repo = await database.getPdsRepo({ did: account.did })
      if (
        !repo ||
        (await getEffectivePdsRepoStatus(database, repo)) !== 'active'
      ) {
        return
      }
    }
    // An account whose Home has not been opened for a while keeps every part
    // but the Home timeline; opening Home queues a full sync (homeOpened.ts).
    await syncBlueskyHome(database, actor, {
      home: !isBlueskyHomeIdle(account)
    })
  }
)
