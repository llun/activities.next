// Sending an edit of a cross-posted post to its Bluesky copy
// (EditBlueskyPostJob). Bluesky's AppView takes one edit per post, in its
// first five minutes, changing only text, language, image alt text or adding
// a self-label (lib/utils/blueskyEditEligibility.ts). The edit here claims
// that one edit (`bluesky_post_edits`, keyed by the copy's uri) and queues
// this job, which rewrites the record with putRecord (swapRecord = the
// version being edited) and waits up to BLUESKY_EDIT_CONFIRM_TRIES seconds
// for the AppView to show it. Shown, the stored copy is refreshed; not shown,
// or not sendable, the author gets a `bluesky_edit_not_shown` notification.
// A transient failure before the write is left to the queue's retries, and
// the maintenance sweep (sweepBlueskyPostEdits) gives up on a row that has not
// moved for BLUESKY_EDIT_GIVE_UP_MS.
import { isBlueskyEditSendingEnabled } from '@/lib/config/bluesky'
import type { BlueskyPostEdit } from '@/lib/database/domains/bluesky/types'
import type { Database } from '@/lib/database/types'
import { EDIT_BLUESKY_POST_JOB_NAME } from '@/lib/jobs/names'
import { resolveActorEmailBrand } from '@/lib/services/email/sender'
import { buildBlueskyEditNotShownEmail } from '@/lib/services/email/templates/blueskyEditNotShown'
import { createNotificationWithPolicy } from '@/lib/services/notifications/createNotificationWithPolicy'
import { sendNotificationAlerts } from '@/lib/services/notifications/sendNotificationAlerts'
import { getQueue } from '@/lib/services/queue'
import type { Actor } from '@/lib/types/domain/actor'
import { type Status, StatusType } from '@/lib/types/domain/status'
import {
  BLUESKY_EDIT_REASONS,
  BLUESKY_EDIT_WINDOW_MS,
  type BlueskyEditSnapshot,
  getBlueskyEditChangeReason,
  getBlueskyEditEligibility
} from '@/lib/utils/blueskyEditEligibility'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { isRecord } from '@/lib/utils/typeGuards'

import { BlueskyActionError } from './actionErrors'
import {
  BlueskyHostedAccountInactiveError,
  BlueskyRequestError,
  BlueskySessionEndedError,
  BlueskyUnexpectedAnswerError,
  getBlueskyAgent
} from './agent'
import { createBlueskyLock } from './client'
import {
  GRAPHIC_MEDIA_LABEL,
  MAX_CROSSPOST_GALLERY_ITEMS,
  MAX_CROSSPOST_IMAGES,
  type PostStatus,
  QUOTE_EMBED_TYPE,
  QUOTE_WITH_MEDIA_EMBED_TYPE,
  buildCrosspostTextFields,
  embedMedia,
  isActorUsable,
  isCrosspostImage,
  isCrosspostableStatus
} from './crosspost'
import {
  markdownToBlueskyPlainText,
  pollHtmlToBlueskyPlainText
} from './crosspostText'
import { blueskyEditNotShownGroupKey } from './editNotShownGroupKey'
import { BLUESKY_NOT_ALLOWED_MESSAGE, isBlueskyAllowed } from './policy'
import { getBlueskyEditRefusal } from './postEditRule'
import {
  CID_V1_BASE32_PATTERN,
  POST_COLLECTION,
  isRetryableBlueskyWriteError
} from './postRecord'
import {
  blueskyActorId,
  blueskyPostWebUrl,
  parseAtUri,
  storeBlueskyPostView
} from './records'
import {
  BLUESKY_REPLY_ACCOUNT_CHANGED_MESSAGE,
  BLUESKY_REPLY_NOT_LINKED_MESSAGE,
  BLUESKY_REPLY_SESSION_ENDED_MESSAGE,
  BLUESKY_REPLY_UNEXPECTED_MESSAGE,
  readPublicPostByUri
} from './replyWrite'
import { isStatsCardImage } from './statsCard'

// The AppView keeps taking an edit a little past five minutes; a job that
// starts later than this does not send it.
export const BLUESKY_EDIT_LATE_GRACE_MS = 30 * 1000
// How long the AppView is given to show a sent edit: this many reads, one a
// second.
export const BLUESKY_EDIT_CONFIRM_TRIES = 15
const BLUESKY_EDIT_CONFIRM_INTERVAL_MS = 1000
// A row still pending or sent after this is given up by the sweep.
export const BLUESKY_EDIT_GIVE_UP_MS = 30 * 60 * 1000
export const BLUESKY_EDIT_LOCK_PREFIX = 'bluesky-post-edit:'

export const BLUESKY_EDIT_LATE_MESSAGE =
  'The edit reached Bluesky after its 5 minutes.'
export const BLUESKY_EDIT_CHANGED_ELSEWHERE_MESSAGE =
  'The Bluesky copy was changed somewhere else.'
export const BLUESKY_EDIT_COPY_GONE_MESSAGE = 'The Bluesky copy was deleted.'
export const BLUESKY_EDIT_NOT_SHOWN_MESSAGE =
  'Bluesky didn’t show the edit. It may only take edits from its own app for now.'
export const BLUESKY_EDIT_REFUSED_MESSAGE = 'Bluesky did not accept the edit.'
export const BLUESKY_EDIT_TIMED_OUT_MESSAGE =
  'Bluesky did not answer for 30 minutes.'
const MAX_REASON_LENGTH = 300

// What of a post an edit may not change on Bluesky (getBlueskyEditEligibility),
// read from a stored status. Attachments are keyed by their media and file, so
// a photo replaced by an edited file counts as a change.
export const toBlueskyEditSnapshot = (
  status: Status
): BlueskyEditSnapshot | null =>
  status.type === StatusType.enum.Announce
    ? null
    : {
        isPoll: status.type === StatusType.enum.Poll,
        summary: status.summary ?? null,
        sensitive: status.sensitive ?? false,
        attachments: status.attachments.map(
          (attachment) => `${attachment.mediaId ?? ''}|${attachment.url}`
        )
      }

// What an own post's edit writes, kept in the edit row's snapshot: the job
// builds the record from it, since the edit is not stored here.
export type OwnBlueskyPostEditContent = {
  kind: 'own'
  // Null keeps the record's own text and facets (and `langs` its languages).
  text: string | null
  facets: unknown[] | null
  langs: string[] | null
  // One per attachment of the post (images, gallery images or a video), in
  // order; null keeps the record's own.
  alts: string[] | null
}

export const parseOwnBlueskyPostEdit = (
  value: string | null
): OwnBlueskyPostEditContent | null => {
  if (!value) return null
  try {
    const parsed: unknown = JSON.parse(value)
    return isRecord(parsed) &&
      parsed.kind === 'own' &&
      (typeof parsed.text === 'string' || parsed.text === null) &&
      (Array.isArray(parsed.facets) || parsed.facets === null) &&
      (parsed.alts === null ||
        (Array.isArray(parsed.alts) &&
          parsed.alts.every((alt) => typeof alt === 'string'))) &&
      (parsed.langs === null ||
        (Array.isArray(parsed.langs) &&
          parsed.langs.every((lang) => typeof lang === 'string')))
      ? (parsed as OwnBlueskyPostEditContent)
      : null
  } catch {
    return null
  }
}

/**
 * Claims the one edit of the Bluesky copy of `before` and queues its job, when
 * the edit that made `after` is one Bluesky takes. Never throws: the edit
 * here is saved whatever happens to its copy.
 */
export const enqueueBlueskyPostEdit = async (
  database: Database,
  { actor, before, after }: { actor: Actor; before: Status; after: Status }
): Promise<void> => {
  try {
    if (!isBlueskyEditSendingEnabled() || !isActorUsable(actor)) return
    const crosspost = await database.getBlueskyCrosspost({
      statusId: after.id
    })
    if (
      crosspost?.state !== 'posted' ||
      !crosspost.uri ||
      !crosspost.cid ||
      crosspost.actorId !== actor.id
    ) {
      return
    }
    const did = crosspost.did ?? parseAtUri(crosspost.uri)?.did
    const beforeSnapshot = toBlueskyEditSnapshot(before)
    const afterSnapshot = toBlueskyEditSnapshot(after)
    if (!did || !beforeSnapshot || !afterSnapshot) return
    const edit = await database.getBlueskyPostEdit({ uri: crosspost.uri })
    const eligibility = getBlueskyEditEligibility({
      windowStart: crosspost.createdAt,
      edited: Boolean(edit),
      editReason: edit?.state === 'skipped' ? edit.error : null,
      before: beforeSnapshot,
      after: afterSnapshot,
      now: Date.now()
    })
    const claim = {
      uri: crosspost.uri,
      statusId: after.id,
      actorId: actor.id,
      did,
      baseCid: crosspost.cid
    }
    if (!eligibility.ok) {
      // The post now differs from its copy in a way no later edit can carry
      // (a later alt text edit would land on the wrong image): the copy takes
      // no edit from now on, and the composer says why.
      if (!edit && COPY_DIVERGING_REASONS.has(eligibility.reason)) {
        await database.claimBlueskyPostEdit({
          ...claim,
          skippedReason: eligibility.reason
        })
      }
      return
    }
    // A link whose grant can't rewrite a post sends no edit, and the composer
    // says edits are not sent. Checked after the skipped record above, so a
    // copy that stopped matching while the link couldn't send still takes no
    // later edit once it can.
    if (!(await database.canSendBlueskyPostEdits({ actorId: actor.id, did }))) {
      return
    }
    // The unique uri is the claim: a concurrent edit that lost it was the
    // post's second edit, which stays here.
    const claimed = await database.claimBlueskyPostEdit({
      ...claim,
      snapshot: JSON.stringify(afterSnapshot)
    })
    if (!claimed) return
    await publishBlueskyPostEdit(crosspost.uri)
  } catch (error) {
    // A row claimed but never queued is given up by the sweep.
    logger.error({
      message: 'Could not queue an edit of a Bluesky cross-post',
      statusId: after.id,
      err: toLoggableError(error)
    })
  }
}

const COPY_DIVERGING_REASONS: ReadonlySet<string> = new Set([
  BLUESKY_EDIT_REASONS.media,
  BLUESKY_EDIT_REASONS.contentWarning,
  BLUESKY_EDIT_REASONS.sensitiveOff
])

// The id carries the claim's time: a claim freed by a run that wrote nothing
// can be claimed again, and a queue keeps finished ids to deduplicate.
export const publishBlueskyPostEdit = (uri: string) =>
  getQueue().publish({
    id: getHashFromString(`${uri}#bluesky-post-edit/${Date.now()}`),
    name: EDIT_BLUESKY_POST_JOB_NAME,
    data: { uri }
  })

const failureReason = (error: unknown): string => {
  if (error instanceof BlueskyHostedAccountInactiveError) return error.message
  if (error instanceof BlueskySessionEndedError) {
    return BLUESKY_REPLY_SESSION_ENDED_MESSAGE
  }
  if (error instanceof BlueskyUnexpectedAnswerError) {
    return BLUESKY_REPLY_UNEXPECTED_MESSAGE
  }
  if (error instanceof BlueskyActionError) return error.message
  if (error instanceof BlueskyRequestError && error.error === 'InvalidSwap') {
    return BLUESKY_EDIT_CHANGED_ELSEWHERE_MESSAGE
  }
  if (error instanceof BlueskyRequestError && error.message) {
    return `${BLUESKY_EDIT_REFUSED_MESSAGE} ${error.message}`.slice(
      0,
      MAX_REASON_LENGTH
    )
  }
  return BLUESKY_EDIT_REFUSED_MESSAGE
}

// The post as it reads here, for the notification's quote.
const postPlainText = (status: Status | null): string => {
  if (!status || status.type === StatusType.enum.Announce) return ''
  // A poll's text and a Bluesky post's are stored as HTML.
  return status.type === StatusType.enum.Poll || status.network === 'bluesky'
    ? pollHtmlToBlueskyPlainText(status.text)
    : markdownToBlueskyPlainText(status.text)
}

const notifyNotShown = async (
  database: Database,
  edit: BlueskyPostEdit,
  reason: string
) => {
  try {
    const notification = await createNotificationWithPolicy(database, {
      actorId: edit.actorId,
      type: 'bluesky_edit_not_shown',
      // Self-addressed: the edited post is the status, and the edit row
      // (named by the group key) holds the reason.
      sourceActorId: edit.actorId,
      statusId: edit.statusId,
      groupKey: blueskyEditNotShownGroupKey(edit.uri)
    })
    if (!notification || notification.filtered) return
    const [actor, status] = await Promise.all([
      database.getActorFromId({ id: edit.actorId }),
      database.getStatus({ statusId: edit.statusId, withReplies: false })
    ])
    sendNotificationAlerts({
      database,
      actorId: edit.actorId,
      sourceActorId: edit.actorId,
      ...(actor ? { sourceActor: actor } : {}),
      statusId: edit.statusId,
      events: [
        {
          type: 'bluesky_edit_not_shown',
          notificationId: notification.id,
          emailContent: actor?.account
            ? {
                recipientEmail: actor.account.email,
                ...buildBlueskyEditNotShownEmail({
                  recipient: actor,
                  brand: await resolveActorEmailBrand(database, actor),
                  reason,
                  // An own post's edit is not stored here: quote it.
                  text:
                    parseOwnBlueskyPostEdit(edit.snapshot)?.text ??
                    postPlainText(status),
                  url: blueskyPostWebUrl(edit.uri) ?? ''
                })
              }
            : undefined
        }
      ]
    })
  } catch (error) {
    logger.error({
      message: 'Could not notify the author of a Bluesky edit not shown',
      uri: edit.uri,
      err: toLoggableError(error)
    })
  }
}

const parseSnapshot = (value: string | null): BlueskyEditSnapshot | null => {
  if (!value) return null
  try {
    const parsed: unknown = JSON.parse(value)
    return isRecord(parsed) && Array.isArray(parsed.attachments)
      ? (parsed as BlueskyEditSnapshot)
      : null
  } catch {
    return null
  }
}

// Gives up on the edit and tells its author why, unless another run already
// finished it.
const giveUp = async (
  database: Database,
  edit: BlueskyPostEdit,
  reason: string,
  { notify = true }: { notify?: boolean } = {}
) => {
  const marked = await database.markBlueskyPostEditNotShown({
    uri: edit.uri,
    error: reason
  })
  if (!marked) return
  logger.warn({
    message: 'Bluesky did not take an edit of a post',
    uri: edit.uri,
    statusId: edit.statusId,
    reason
  })
  if (notify) await notifyNotShown(database, edit, reason)
}

// JSON with sorted keys, so two records compare by content.
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    isRecord(item) && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1))
        )
      : item
  )

/**
 * The edit's facets in the shape the record already has them. The AppView
 * compares facets with only their byte ranges removed, and Bluesky's own app
 * writes a `$type` on each facet (another app may write other keys), so a
 * facet whose features are unchanged keeps the record's object with only its
 * `index` moved. A facet that does change is left as built, for the edit rule
 * (postEditRule.ts) to refuse.
 */
export const keepRecordFacetShapes = (
  recordFacets: unknown,
  facets: unknown[]
): unknown[] => {
  if (!Array.isArray(recordFacets) || recordFacets.length !== facets.length) {
    return facets
  }
  return facets.map((facet, index) => {
    const kept: unknown = recordFacets[index]
    return isRecord(kept) &&
      isRecord(facet) &&
      canonical(kept.features) === canonical(facet.features)
      ? { ...kept, index: facet.index }
      : facet
  })
}

const utf8 = new TextEncoder()

// Every place `needle` starts in `haystack`, overlaps included.
const placesOf = (haystack: Uint8Array, needle: Uint8Array): number[] => {
  const places: number[] = []
  if (needle.length === 0) return places
  outer: for (let at = 0; at + needle.length <= haystack.length; at++) {
    for (let offset = 0; offset < needle.length; offset++) {
      if (haystack[at + offset] !== needle[offset]) continue outer
    }
    places.push(at)
  }
  return places
}

// A byte that can continue a link, mention or tag. Bluesky's app reads a
// link or tag through any character but a space (trimming some trailing
// punctuation afterwards), so that is any printable ASCII byte, and any
// non-ASCII one.
const continuesWord = (byte: number | undefined) =>
  byte !== undefined && (byte >= 0x80 || (byte >= 0x21 && byte <= 0x7e))

// What stands next to `from`, going one way (`step` 1 or -1): the printable
// ASCII bytes, then the byte of a non-ASCII character it runs into (its
// first byte going right, its last going left). Going right, punctuation
// that ends the run before a space or the end of the text is left out:
// Bluesky's app trims it from a link or tag, and a handle stops before it.
const edgeText = (bytes: Uint8Array, from: number, step: 1 | -1): string => {
  let run = ''
  let at = from
  for (; continuesWord(bytes[at]) && bytes[at]! < 0x80; at += step) {
    run += String.fromCharCode(bytes[at]!)
  }
  if (continuesWord(bytes[at])) return `${run}\u0080${bytes[at]}`
  return step === 1 ? run.replace(/[.,;:!?)"']+$/, '') : run
}

// The edit did not lengthen the facet's text: on each side the neighbouring
// byte cannot continue a link, mention or tag, or what stands there is what
// the record had (edgeText), so `@alice.bsky.social.` at a sentence end does
// not pass as `@alice.bsky.social.example`, nor `example.com/a ` as
// `example.com/a?ref=1`, while `#foo-bar` may become `#foo-bar!`. A
// non-ASCII character is compared by one byte only, so text in a script
// written without spaces (Thai, Japanese) next to a facet can still be
// edited.
const sameEdge = (
  before: Uint8Array,
  was: number,
  after: Uint8Array,
  now: number,
  step: 1 | -1
) =>
  !continuesWord(after[now]) ||
  edgeText(after, now, step) === edgeText(before, was, step)

const sameEdges = (
  before: Uint8Array,
  range: { start: number; end: number },
  after: Uint8Array,
  at: number,
  end: number
) =>
  sameEdge(before, range.start - 1, after, at - 1, -1) &&
  sameEdge(before, range.end, after, end, 1)

const byteRange = (facet: unknown): { start: number; end: number } | null => {
  if (!isRecord(facet) || !isRecord(facet.index)) return null
  const { byteStart, byteEnd } = facet.index
  return Number.isInteger(byteStart) &&
    Number.isInteger(byteEnd) &&
    (byteStart as number) >= 0 &&
    (byteEnd as number) > (byteStart as number)
    ? { start: byteStart as number, end: byteEnd as number }
    : null
}

/**
 * An own post's facets after a text edit. Our detector does not read text
 * exactly as Bluesky's app does (a `#foo-bar` tag, a link it shortened, a
 * mention whose handle changed), and the AppView refuses any change to a
 * facet's features, so the record's facets are carried over: each one moves
 * to where the text it covered (the same bytes) is found again, in order.
 * That holds only while every one of them is found, at the same occurrence
 * and not lengthened (a link given a path, a tag a suffix, keeps its old
 * target otherwise), and every facet of the edit's own sits inside one; otherwise the edit's facets are used as
 * built, in the record's shape where they match, for the edit rule
 * (postEditRule.ts) to judge. A link another app put on a plain word
 * (`here`) is counted inside other words too (`there`), so an edit that adds
 * or drops one is refused rather than risk moving the link.
 */
export const carryRecordFacets = (
  recordText: unknown,
  recordFacets: unknown,
  text: string,
  facets: unknown[]
): unknown[] => {
  const fallback = () => keepRecordFacetShapes(recordFacets, facets)
  if (
    typeof recordText !== 'string' ||
    !Array.isArray(recordFacets) ||
    recordFacets.length === 0
  ) {
    return fallback()
  }
  const before = utf8.encode(recordText)
  const after = utf8.encode(text)
  const carried: {
    facet: Record<string, unknown>
    start: number
    end: number
  }[] = []
  let cursor = 0
  for (const facet of recordFacets) {
    const range = byteRange(facet)
    if (!range || range.end > before.length || !isRecord(facet)) {
      return fallback()
    }
    // The same text may stand more than once: the facet moves to the same
    // occurrence of it, and only while the edit kept every occurrence.
    const needle = before.subarray(range.start, range.end)
    const was = placesOf(before, needle)
    const now = placesOf(after, needle)
    const at = now[was.indexOf(range.start)]
    if (was.length !== now.length || at === undefined || at < cursor) {
      return fallback()
    }
    const end = at + needle.length
    if (!sameEdges(before, range, after, at, end)) return fallback()
    carried.push({ facet, start: at, end })
    cursor = end
  }
  // Each facet the edit's text gives must sit inside one carried over.
  // Our tags keep a trailing `_`, which Bluesky's leave out.
  const covered = facets.every((built) => {
    const range = byteRange(built)
    if (range === null) return false
    let builtEnd = range.end
    while (builtEnd > range.start + 1 && after[builtEnd - 1] === 0x5f) {
      builtEnd--
    }
    return carried.some(
      ({ start, end }) => start <= range.start && builtEnd <= end
    )
  })
  if (!covered) return fallback()
  return carried.map(({ facet, start, end }) => ({
    ...facet,
    index: {
      ...(isRecord(facet.index) ? facet.index : {}),
      byteStart: start,
      byteEnd: end
    }
  }))
}

/**
 * The copy's record after the edit: `current` with the text, facets and
 * language the status reads now, each image's alt text, and the
 * `graphic-media` label added when the post is sensitive. Everything else
 * (the images themselves, a link card, the reply refs, createdAt) is kept as
 * it is, since Bluesky takes no other change.
 */
export const buildEditedRecord = async (
  database: Database,
  actor: Actor,
  status: PostStatus,
  current: Record<string, unknown>
): Promise<Record<string, unknown>> => {
  const outer = isRecord(current.embed) ? current.embed : null
  // A copy that quotes the quoted post's own copy keeps its media under
  // `media`, and its text does not link the quoted post.
  const quoteEmbedded =
    outer?.$type === QUOTE_EMBED_TYPE ||
    outer?.$type === QUOTE_WITH_MEDIA_EMBED_TYPE
  const embed = embedMedia(outer)
  // The copy's images: an images embed's `images`, or a gallery's `items`.
  const imagesKey =
    embed?.$type === 'app.bsky.embed.images'
      ? 'images'
      : embed?.$type === 'app.bsky.embed.gallery'
        ? 'items'
        : null
  const allRecordImages: unknown[] =
    imagesKey && embed && Array.isArray(embed[imagesKey])
      ? embed[imagesKey]
      : []
  // An activity's stats card (statsCard.ts) is always the copy's last image
  // and keeps its own alt text: only the images before it are the post's.
  // Known by the record alone, since the activity file may be gone by now.
  const card = isStatsCardImage(allRecordImages.at(-1))
    ? allRecordImages.at(-1)
    : null
  const recordImages = card ? allRecordImages.slice(0, -1) : allRecordImages
  const hasContentWarning = Boolean(status.summary?.trim())
  const imageAttachments = status.attachments.filter(isCrosspostImage)
  const imageLimit =
    imagesKey === 'items' ? MAX_CROSSPOST_GALLERY_ITEMS : MAX_CROSSPOST_IMAGES
  const keptImages = imageAttachments.slice(0, imageLimit)
  // As the cross-post decided: media the copy could not carry links back here.
  const hasDroppedMedia =
    imageAttachments.length > imageLimit ||
    status.attachments.length > imageAttachments.length ||
    (!hasContentWarning && recordImages.length < keptImages.length)
  const fields = await buildCrosspostTextFields(database, actor, status, {
    isReply: isRecord(current.reply),
    hasDroppedMedia,
    quoteEmbedded
  })

  const {
    facets: _facets,
    langs: _langs,
    ...rest
  }: Record<string, unknown> = current
  const next: Record<string, unknown> = { ...rest, text: fields.text }
  if (fields.facets) {
    next.facets = keepRecordFacetShapes(current.facets, fields.facets)
  }
  if (fields.langs) next.langs = fields.langs

  // Alt text follows the images in order, only while they still pair up one
  // to one (a later edit may have changed the images, which the copy keeps).
  if (
    embed &&
    imagesKey &&
    recordImages.length > 0 &&
    recordImages.length === keptImages.length
  ) {
    const withAlts = {
      ...embed,
      [imagesKey]: [
        ...recordImages.map((image, index) =>
          isRecord(image)
            ? { ...image, alt: keptImages[index]?.name ?? '' }
            : image
        ),
        ...(card ? [card] : [])
      ]
    }
    next.embed = embed === outer ? withAlts : { ...outer, media: withAlts }
  }

  // Self-labels are only ever added: Bluesky takes no removal.
  if (status.sensitive && recordImages.length > 0) {
    const labels = isRecord(current.labels) ? current.labels : null
    const values = Array.isArray(labels?.values) ? labels.values : []
    const hasLabel = values.some(
      (value) => isRecord(value) && value.val === GRAPHIC_MEDIA_LABEL
    )
    if (!hasLabel) {
      next.labels = {
        $type: 'com.atproto.label.defs#selfLabels',
        ...(labels ?? {}),
        values: [...values, { val: GRAPHIC_MEDIA_LABEL }]
      }
    }
  }
  return next
}

// Reads the AppView until it shows `cid` for the copy, at most
// BLUESKY_EDIT_CONFIRM_TRIES times. The view, or null.
const waitForAppView = async (
  uri: string,
  cid: string,
  sleep: (ms: number) => Promise<void>
) => {
  for (let attempt = 0; attempt < BLUESKY_EDIT_CONFIRM_TRIES; attempt++) {
    if (attempt > 0) await sleep(BLUESKY_EDIT_CONFIRM_INTERVAL_MS)
    try {
      const view = await readPublicPostByUri(uri)
      if (view?.cid === cid) return view
    } catch (error) {
      logger.info({
        message: 'Could not read a Bluesky post while confirming its edit',
        uri,
        err: toLoggableError(error)
      })
    }
  }
  return null
}

const confirmEdit = async (
  database: Database,
  edit: BlueskyPostEdit,
  newCid: string,
  sleep: (ms: number) => Promise<void>
) => {
  const view = await waitForAppView(edit.uri, newCid, sleep)
  if (!view) {
    await giveUp(database, edit, BLUESKY_EDIT_NOT_SHOWN_MESSAGE)
    return
  }
  if (!(await database.markBlueskyPostEditShown({ uri: edit.uri }))) return
  // Best effort: the copy here catches up with the next sync otherwise.
  try {
    if (view.at.did === edit.did) {
      await storeBlueskyPostView(database, view, { refresh: true })
    }
  } catch (error) {
    logger.info({
      message: 'Bluesky shows an edit; the stored copy was not refreshed',
      uri: edit.uri,
      err: toLoggableError(error)
    })
  }
}

type EditTarget = {
  actor: Actor
  // When the post's edit window opened (ms).
  windowStart: number
  // A later edit here Bluesky can't follow, which ends the claimed one.
  laterChange: string | null
  // The record after the edit, from the one Bluesky holds.
  buildRecord: (
    current: Record<string, unknown>
  ) => Promise<Record<string, unknown>>
}

// What the edit row's post is now, or null when it has nothing left to send
// (the post or its copy deleted or narrowed, the author gone).
const resolveEditTarget = async (
  database: Database,
  edit: BlueskyPostEdit
): Promise<EditTarget | null> => {
  const own = parseOwnBlueskyPostEdit(edit.snapshot)
  const [status, actor] = await Promise.all([
    database.getStatus({ statusId: edit.statusId, withReplies: false }),
    database.getActorFromId({ id: edit.actorId })
  ])
  if (!status || !actor || !isActorUsable(actor)) return null

  if (own) {
    // The author's own Bluesky post: still that account's, at that uri.
    const record = await database.getBlueskyRecordByStatusId({
      statusId: status.id
    })
    if (
      status.network !== 'bluesky' ||
      status.type !== StatusType.enum.Note ||
      status.actorId !== blueskyActorId(edit.did) ||
      record?.uri !== edit.uri ||
      // A cross-post's copy takes its edit from the post it copies.
      (await database.getBlueskyCrosspostByUri({ uri: edit.uri }))
    ) {
      return null
    }
    return {
      actor,
      windowStart: status.createdAt,
      laterChange: null,
      buildRecord: async (current) => buildOwnEditedRecord(current, own)
    }
  }

  const crosspost = await database.getBlueskyCrosspost({
    statusId: edit.statusId
  })
  if (
    !crosspost ||
    crosspost.uri !== edit.uri ||
    crosspost.state !== 'posted' ||
    !isCrosspostableStatus(status)
  ) {
    return null
  }
  // A later edit here changed what Bluesky can't follow: sending the post as
  // it now is would carry that change too, and the claimed edit is gone.
  const claimedSnapshot = parseSnapshot(edit.snapshot)
  const currentSnapshot = toBlueskyEditSnapshot(status)
  return {
    actor,
    windowStart: crosspost.createdAt,
    laterChange:
      claimedSnapshot && currentSnapshot
        ? getBlueskyEditChangeReason(claimedSnapshot, currentSnapshot)
        : null,
    // Built from the post as it is now: the job may run after a later edit.
    buildRecord: (current) =>
      buildEditedRecord(database, actor, status, current)
  }
}

// The alt text of an own post's media could not be paired with its record:
// the edit is given up (and its author told) rather than sent without it.
export const BLUESKY_OWN_EDIT_ALT_MESSAGE =
  'Bluesky couldn’t take the new alt text for this post’s media.'

// `media` (an images, gallery or video embed) with `alts` in order, or null
// when they do not pair up one to one.
const mediaWithAlts = (
  media: Record<string, unknown>,
  alts: string[]
): Record<string, unknown> | null => {
  const listKey =
    media.$type === 'app.bsky.embed.images'
      ? 'images'
      : media.$type === 'app.bsky.embed.gallery'
        ? 'items'
        : null
  if (listKey) {
    const list = media[listKey]
    if (
      !Array.isArray(list) ||
      list.length === 0 ||
      list.length !== alts.length ||
      !list.every(isRecord)
    ) {
      return null
    }
    return {
      ...media,
      [listKey]: list.map((item, index) => ({ ...item, alt: alts[index] }))
    }
  }
  if (media.$type === 'app.bsky.embed.video' && alts.length === 1) {
    return { ...media, alt: alts[0] }
  }
  return null
}

/**
 * An own post's record after the edit: `current` with the claimed text and
 * facets, languages and each image's (or the video's) alt text, in order.
 * Everything else (the media, a link card, the reply refs, labels,
 * createdAt) is kept. Throws a BlueskyActionError when the alt text cannot be
 * paired with the record's media.
 */
export const buildOwnEditedRecord = (
  current: Record<string, unknown>,
  own: OwnBlueskyPostEditContent
): Record<string, unknown> => {
  const next: Record<string, unknown> = { ...current }
  if (own.text !== null) {
    next.text = own.text
    delete next.facets
    const facets = carryRecordFacets(
      current.text,
      current.facets,
      own.text,
      own.facets ?? []
    )
    if (facets.length > 0) next.facets = facets
  }
  // A Mastodon app sends one language with every edit (its default, since a
  // post stored from Bluesky shows none here), so a lone language only sets
  // the record's when it lists none: it never swaps the author's.
  const keepsLangs =
    own.langs?.length === 1 &&
    Array.isArray(current.langs) &&
    current.langs.some((lang) => typeof lang === 'string' && lang.trim())
  if (own.langs !== null && !keepsLangs) {
    delete next.langs
    if (own.langs.length > 0) next.langs = own.langs
  }
  const alts = own.alts
  if (!alts) return next
  // A quote with media keeps it under `media` (records.ts reads both).
  const embed = isRecord(current.embed) ? current.embed : null
  const media =
    embed?.$type === 'app.bsky.embed.recordWithMedia' && isRecord(embed.media)
      ? embed.media
      : embed
  const withAlts = media ? mediaWithAlts(media, alts) : null
  if (!embed || !withAlts) {
    throw new BlueskyActionError(BLUESKY_OWN_EDIT_ALT_MESSAGE)
  }
  next.embed = media === embed ? withAlts : { ...embed, media: withAlts }
  return next
}

const sendEdit = async (
  database: Database,
  edit: BlueskyPostEdit,
  sleep: (ms: number) => Promise<void>
) => {
  if (edit.state === 'sent' && edit.newCid) {
    await confirmEdit(database, edit, edit.newCid, sleep)
    return
  }

  const target = await resolveEditTarget(database, edit)
  // The post was deleted or narrowed, and its copy with it: nothing to send.
  if (!target) {
    await database.deleteUnsentBlueskyPostEdit({ uri: edit.uri })
    return
  }
  const { actor, laterChange } = target
  if (!isBlueskyEditSendingEnabled()) {
    // Turned off after the edit was queued: as if it never was.
    await database.deleteUnsentBlueskyPostEdit({ uri: edit.uri })
    return
  }
  const late =
    Date.now() >
    target.windowStart + BLUESKY_EDIT_WINDOW_MS + BLUESKY_EDIT_LATE_GRACE_MS
  // An earlier run that may have written (its hash is kept) looks first: a
  // write whose answer was lost is adopted, however late the retry.
  if (late && !edit.recordHash) {
    await giveUp(database, edit, BLUESKY_EDIT_LATE_MESSAGE)
    return
  }
  // As with late: a run that may have written looks before it gives up.
  if (laterChange && !edit.recordHash) {
    await giveUp(database, edit, laterChange)
    return
  }

  const at = parseAtUri(edit.uri)
  if (!at || at.collection !== POST_COLLECTION) {
    await giveUp(database, edit, BLUESKY_REPLY_UNEXPECTED_MESSAGE)
    return
  }

  let newCid: string
  try {
    if (!(await isBlueskyAllowed(database))) {
      throw new BlueskyActionError(BLUESKY_NOT_ALLOWED_MESSAGE)
    }
    const agent = await getBlueskyAgent(database, actor)
    if (!agent) throw new BlueskyActionError(BLUESKY_REPLY_NOT_LINKED_MESSAGE)
    if (agent.did !== edit.did || at.did !== edit.did) {
      throw new BlueskyActionError(BLUESKY_REPLY_ACCOUNT_CHANGED_MESSAGE)
    }
    // Linked again since the claim with a grant that can't rewrite a post:
    // as if the edit was never queued.
    if (
      !(await database.canSendBlueskyPostEdits({
        actorId: actor.id,
        did: edit.did
      }))
    ) {
      await database.deleteUnsentBlueskyPostEdit({ uri: edit.uri })
      return
    }

    let found: { cid?: unknown; value?: unknown }
    try {
      found = await agent.get<{ cid?: unknown; value?: unknown }>(
        'com.atproto.repo.getRecord',
        { repo: at.did, collection: at.collection, rkey: at.rkey }
      )
    } catch (error) {
      if (
        error instanceof BlueskyRequestError &&
        (error.error === 'RecordNotFound' || error.status === 404)
      ) {
        // Deleted on Bluesky: nothing kept an earlier version to tell about.
        await giveUp(database, edit, BLUESKY_EDIT_COPY_GONE_MESSAGE, {
          notify: false
        })
        return
      }
      throw error
    }
    if (
      typeof found.cid !== 'string' ||
      !CID_V1_BASE32_PATTERN.test(found.cid) ||
      !isRecord(found.value)
    ) {
      throw new BlueskyUnexpectedAnswerError('com.atproto.repo.getRecord')
    }

    const record = await target.buildRecord(found.value)
    const recordHash = getHashFromString(canonical(record))
    if (found.cid !== edit.baseCid) {
      // A write whose answer was lost left this very record there (or the
      // one an earlier run wrote, before a later edit here): adopt it.
      const foundHash = getHashFromString(canonical(found.value))
      if (foundHash !== recordHash && foundHash !== edit.recordHash) {
        await giveUp(database, edit, BLUESKY_EDIT_CHANGED_ELSEWHERE_MESSAGE)
        return
      }
      newCid = found.cid
    } else if (canonical(found.value) === canonical(record)) {
      // Nothing the copy shows changed (the edit was to text a content
      // warning hides, say): the post can still take a real edit later.
      await database.deleteUnsentBlueskyPostEdit({ uri: edit.uri })
      return
    } else if (late || laterChange) {
      await giveUp(database, edit, laterChange ?? BLUESKY_EDIT_LATE_MESSAGE)
      return
    } else {
      // An edit the AppView would refuse would leave the repo and the
      // AppView showing different versions: give it up unwritten.
      const refusal = getBlueskyEditRefusal(
        found.value,
        record,
        BLUESKY_EDIT_REFUSED_MESSAGE
      )
      if (refusal) {
        await giveUp(database, edit, refusal)
        return
      }
      await database.setBlueskyPostEditRecordHash({ uri: edit.uri, recordHash })
      const answer = await agent.post<{ cid?: unknown }>(
        'com.atproto.repo.putRecord',
        {
          repo: at.did,
          collection: at.collection,
          rkey: at.rkey,
          record,
          swapRecord: edit.baseCid
        }
      )
      if (
        typeof answer?.cid !== 'string' ||
        !CID_V1_BASE32_PATTERN.test(answer.cid)
      ) {
        throw new BlueskyUnexpectedAnswerError('com.atproto.repo.putRecord')
      }
      newCid = answer.cid
    }
  } catch (error) {
    if (isRetryableBlueskyWriteError(error)) throw error
    await giveUp(database, edit, failureReason(error))
    return
  }

  // A failure here is retried: the retry finds this record and adopts it.
  if (!(await database.markBlueskyPostEditSent({ uri: edit.uri, newCid }))) {
    return
  }
  await confirmEdit(database, { ...edit, state: 'sent', newCid }, newCid, sleep)
}

/**
 * Sends the claimed edit of the Bluesky post `uri` and waits for the AppView
 * to show it. A no-op when the edit is done, gone or being sent by another
 * run. Throws only what the queue should retry.
 */
export const sendBlueskyPostEdit = async (
  database: Database,
  uri: string,
  {
    sleep = (ms: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, ms))
  }: { sleep?: (ms: number) => Promise<void> } = {}
): Promise<void> => {
  const edit = await database.getBlueskyPostEdit({ uri })
  if (!edit || (edit.state !== 'pending' && edit.state !== 'sent')) return
  await createBlueskyLock(database)(
    `${BLUESKY_EDIT_LOCK_PREFIX}${uri}`,
    async () => {
      // Re-read inside the lock: another run may have finished it.
      const current = await database.getBlueskyPostEdit({ uri })
      if (
        !current ||
        (current.state !== 'pending' && current.state !== 'sent')
      ) {
        return
      }
      await sendEdit(database, current, sleep)
    }
  )
}

/**
 * The maintenance sweep's part: an edit still pending or sent after
 * BLUESKY_EDIT_GIVE_UP_MS (its job lost, or its retries over) is given up
 * and its author told. It never calls Bluesky.
 */
export const sweepBlueskyPostEdits = async (
  database: Database,
  now = Date.now()
): Promise<void> => {
  const stale = await database.getStaleBlueskyPostEdits({
    updatedBefore: now - BLUESKY_EDIT_GIVE_UP_MS
  })
  for (const edit of stale) {
    await giveUp(database, edit, BLUESKY_EDIT_TIMED_OUT_MESSAGE)
  }
}
