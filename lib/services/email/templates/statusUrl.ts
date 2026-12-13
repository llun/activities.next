import { type EmailBrand, brandBaseURL } from '@/lib/services/email/brand'
import { getShortName } from '@/lib/services/email/layout/actorDisplay'
import { ActorProfile, getMention } from '@/lib/types/domain/actor'
import { EditableStatus } from '@/lib/types/domain/status'
import { getStatusDetailPath } from '@/lib/utils/getStatusDetailPath'

/**
 * Absolute URL of a status on the RECIPIENT's own server, so the link resolves
 * for them whether the post is local or remote.
 *
 * Replaces four near-identical private copies (one of which had drifted) that
 * each hardcoded `https://${config.host}` — wrong on an
 * `ACTIVITIES_INSECURE_AUTH=true` deployment. Built on `getStatusDetailPath` so
 * email links are byte-identical to the ones the web UI renders.
 *
 * Falls back to `status.url` when the status has no actor and no path can be
 * derived. That value is remote-controlled, so callers must pass it through the
 * layout's URL check rather than emitting it directly — `button` and
 * `fallbackUrl` already do.
 *
 * Takes `EditableStatus` rather than the wider `Status`: only a Note or a Poll
 * carries a `url`, and an Announce is never what a notification email quotes —
 * the call sites unwrap to the original status first.
 */
export const getEmailStatusUrl = (
  status: EditableStatus,
  brand?: EmailBrand
): string => {
  const path = getStatusDetailPath(status)
  return path ? `${brandBaseURL(brand)}${path}` : status.url
}

/** Absolute URL of an actor's profile on the recipient's own server. */
export const getEmailActorUrl = (handle: string, brand?: EmailBrand): string =>
  `${brandBaseURL(brand)}/${handle}`

/** Absolute URL of `actor`'s profile on the recipient's own server. */
export const getEmailActorProfileUrl = (
  actor: ActorProfile,
  brand?: EmailBrand
): string => getEmailActorUrl(getMention(actor, true), brand)

/**
 * The actor's short name as a headline run, linked to their profile on the
 * recipient's server ("Ben" in "Ben reposted your post").
 */
export const getEmailActorName = (
  actor: ActorProfile,
  brand?: EmailBrand
): { readonly name: string; readonly href: string } => ({
  name: getShortName(actor),
  href: getEmailActorProfileUrl(actor, brand)
})
