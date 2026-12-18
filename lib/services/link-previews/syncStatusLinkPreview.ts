import {
  pickSuspendedDomains,
  resolveLinkPreviewAuthors
} from '@/lib/database/domains/linkPreview/authors'
import { toStatusLinkPreview } from '@/lib/database/domains/linkPreview/queries'
import { Database } from '@/lib/database/types'
import { FETCH_LINK_PREVIEW_JOB_NAME } from '@/lib/jobs/names'
import { fetchLinkPreviewInline } from '@/lib/services/link-previews/fetchLinkPreview'
import { resolveStatusPreviewUrl } from '@/lib/services/link-previews/resolveStatusPreviewUrl'
import { getQueue } from '@/lib/services/queue'
import { getResolvedServerSettings } from '@/lib/services/serverSettings'
import {
  Status,
  StatusLinkPreview,
  StatusType
} from '@/lib/types/domain/status'
import { formatFediverseCreator } from '@/lib/utils/fediverseCreator'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

// A link shared widely is fetched by every server that receives the post, all
// at once — the "link preview stampede" that has repeatedly knocked over small
// sites. Spreading remote fetches across a minute is the same mitigation
// Mastodon applies.
export const LINK_PREVIEW_REMOTE_JITTER_SECONDS = 60

export type SyncStatusLinkPreviewParams = {
  database: Database
  status: Status
}

export type SyncStatusLinkPreviewResult = {
  linkPreview: StatusLinkPreview | null
  pending: boolean
}

// The card a create or edit answers with carries the same `authors` credit a
// later read of the status hydrates. One card names at most one handle.
const withAuthors = async (
  database: Database,
  linkPreview: StatusLinkPreview
): Promise<StatusLinkPreview> =>
  (
    await resolveLinkPreviewAuthors([linkPreview], {
      lookupActors: async (handles) =>
        new Map(
          await Promise.all(
            handles.map(
              async (handle) =>
                [
                  formatFediverseCreator(handle),
                  await database.getActorFromUsername(handle)
                ] as const
            )
          )
        ),
      getSuspendedDomains: async (domains) => {
        if (domains.length === 0) return new Set()
        return pickSuspendedDomains(
          domains,
          await database.getDomainBlocksForDomains(domains)
        )
      }
    })
  )[0]

const enqueueFetchLinkPreviewJob = async ({
  shouldDelay,
  status,
  url
}: {
  shouldDelay: boolean
  status: Status
  url: string
}) => {
  const statusRevision = status.updatedAt ?? status.createdAt ?? 0
  await getQueue().publish({
    // Stable per (status, revision, url): a redelivered message dedupes, while
    // an edit pointing somewhere new or returning to a previous URL gets its own job.
    id: getHashFromString(`${status.id}:${statusRevision}:link-preview:${url}`),
    name: FETCH_LINK_PREVIEW_JOB_NAME,
    data: { statusId: status.id, url },
    // NoQueue has no scheduler and silently drops a delayed message, so the
    // delay is only ever attached when something can honour it.
    ...(shouldDelay
      ? {
          delaySeconds:
            1 +
            Math.floor(Math.random() * (LINK_PREVIEW_REMOTE_JITTER_SECONDS - 1))
        }
      : {})
  })
}

/**
 * Decide which link (if any) a status should show a card for, resolve it inline
 * when fast enough for a local author, or enqueue the background fetch.
 *
 * Called wherever a status's text is written: local create and edit, and the
 * inbound federation create and update. Every failure here is swallowed — a
 * preview card is decoration, and losing one must never fail posting or the
 * ingest of someone else's post.
 */
export const syncStatusLinkPreview = async ({
  database,
  status
}: SyncStatusLinkPreviewParams): Promise<SyncStatusLinkPreviewResult> => {
  try {
    // A boost carries no text of its own; the card belongs to the status it
    // wraps, which was resolved when that status was stored.
    if (status.type === StatusType.enum.Announce) {
      return { linkPreview: null, pending: false }
    }

    const url = await resolveStatusPreviewUrl({ database, status })

    if (!url) {
      // An edit can remove the last link, and the card has to go with it. This
      // runs regardless of the switch: turning link previews off stops new
      // FETCHES, and must not also strand a card on a post that no longer
      // links anything.
      await database.deleteStatusLinkPreview({ statusId: status.id })
      return { linkPreview: null, pending: false }
    }

    // An edit can also SWAP one link for another, which the check above does
    // not cover. Drop a card belonging to the previous link before doing
    // anything else, so the post is never showing a card for a page it no
    // longer mentions — and so this still happens when fetching is turned off,
    // where nothing would otherwise replace it.
    //
    // Compared on `urlHash`, which is the cache key derived from the REQUESTED
    // url. The card's own `url` is where the content came from after redirects,
    // so comparing that would drop a perfectly good card for any shortened or
    // redirecting link.
    const urlHash = getHashFromString(url)
    const attached = await database.getStatusLinkPreviews({
      statusIds: [status.id]
    })
    const attachedPreview = attached.get(status.id)
    if (attachedPreview && attachedPreview.urlHash !== urlHash) {
      await database.deleteStatusLinkPreview({ statusId: status.id })
    }

    const { network } = await getResolvedServerSettings(database)
    if (!network.linkPreviews) {
      if (
        attachedPreview &&
        attachedPreview.urlHash === urlHash &&
        attachedPreview.fetchStatus === 'completed'
      ) {
        return {
          linkPreview: await withAuthors(
            database,
            toStatusLinkPreview(attachedPreview)
          ),
          pending: false
        }
      }
      return { linkPreview: null, pending: false }
    }

    const runsInline = Boolean(getQueue().runsInline)
    if (status.isLocalActor && !runsInline) {
      const inline = await fetchLinkPreviewInline({ database, url })
      if (inline.record) {
        // Re-verify the status still points to this URL (handles concurrent edits
        // or deletes on both cache hits and HTTP fetches) before linking.
        const latestStatus = await database.getStatus({
          statusId: status.id,
          withReplies: false
        })
        const latestUrl =
          latestStatus && latestStatus.type !== StatusType.enum.Announce
            ? await resolveStatusPreviewUrl({
                database,
                status: latestStatus
              })
            : null
        if (latestUrl !== url) {
          return { linkPreview: null, pending: false }
        }
        await database.linkStatusLinkPreview({
          statusId: status.id,
          urlHash: inline.record.urlHash
        })
        if (inline.timedOut) {
          await enqueueFetchLinkPreviewJob({
            shouldDelay: false,
            status,
            url
          })
        }
        return {
          linkPreview: await withAuthors(
            database,
            toStatusLinkPreview(inline.record)
          ),
          pending: false
        }
      }
      if (!inline.timedOut) {
        return { linkPreview: null, pending: false }
      }
      await enqueueFetchLinkPreviewJob({ shouldDelay: false, status, url })
      return { linkPreview: null, pending: true }
    }

    if (runsInline) {
      await enqueueFetchLinkPreviewJob({ shouldDelay: false, status, url })
      const linked = await database.getStatusLinkPreviews({
        statusIds: [status.id]
      })
      const record = linked.get(status.id)
      return {
        linkPreview:
          record && record.fetchStatus === 'completed'
            ? await withAuthors(database, toStatusLinkPreview(record))
            : null,
        pending: false
      }
    }

    // A remote post reaches many servers at once; stagger background fetches.
    await enqueueFetchLinkPreviewJob({ shouldDelay: true, status, url })
    return { linkPreview: null, pending: true }
  } catch (error) {
    logger.warn({
      message: 'linkPreview: failed to schedule preview card fetch',
      statusId: status.id,
      error: error instanceof Error ? error.message : String(error),
      err: toLoggableError(error)
    })
    return { linkPreview: null, pending: false }
  }
}
