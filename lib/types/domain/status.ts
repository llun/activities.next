import identity from 'lodash/identity'
import { z } from 'zod'

import { AnnounceStatus } from '@/lib/activities/announceStatus'
import {
  BaseNote,
  getAttachments,
  getContent,
  getLanguage,
  getReply,
  getStatusUrl,
  getSummary
} from '@/lib/activities/note'
import type { Announce as ActivityPubAnnounce } from '@/lib/types/activitypub/activities'
import { ActorProfile } from '@/lib/types/domain/actor'
import { Attachment } from '@/lib/types/domain/attachment'
import { BlueskyLabelSchema } from '@/lib/types/domain/blueskyLabelSchema'
import { PollChoice } from '@/lib/types/domain/pollChoice'
import { StatusFitnessFile } from '@/lib/types/domain/statusFitnessFile'
import {
  getOriginalStatus,
  hasStatusBeenEdited,
  isBlueskyStatus
} from '@/lib/types/domain/statusHelpers'
import { Tag } from '@/lib/types/domain/tag'
import { StatusReaction } from '@/lib/types/mastodon/statusReaction'
import { isSameActivityPubOrigin } from '@/lib/utils/activitypub'
import { isHttpUrl } from '@/lib/utils/isHttpUrl'

export {
  StatusFitnessFile,
  getOriginalStatus,
  hasStatusBeenEdited,
  isBlueskyStatus
}

export const StatusType = z.enum(['Note', 'Announce', 'Poll'])
export type StatusType = z.infer<typeof StatusType>

export const StatusEditChange = z.enum([
  'text-added',
  'text-updated',
  'text-removed',
  'images-added',
  'images-updated',
  'images-removed',
  'attachments-added',
  'attachments-updated',
  'attachments-removed',
  'content-warning-changed',
  'sensitive-setting-changed',
  'poll-options-changed'
])
export type StatusEditChange = z.infer<typeof StatusEditChange>

export const Edited = z.object({
  text: z.string(),
  sanitizedHtml: z.string().optional(),
  // Historical snapshots normalize missing or malformed text to an empty
  // string. Keep its availability so the UI can distinguish unknown text
  // from an intentionally blank revision.
  textAvailable: z.boolean().optional(),
  summary: z.string().nullable().optional(),
  createdAt: z.number(),
  // `editedAt` is the time this revision was superseded, so it dates the
  // transition described by `changes` rather than the revision's creation.
  editedAt: z.number().optional(),
  changes: StatusEditChange.array().optional(),
  changeDetailsUnavailable: z.boolean().optional()
})

export type Edited = z.infer<typeof Edited>

// The five *persisted* quote-edge states. The viewer-relative states
// (unauthorized | blocked_account | blocked_domain | muted_account) are never
// stored — they are computed at serialization time from the viewer's
// relationship to the quoted status (the Mastodon serializer currently emits
// `deleted`/`unauthorized`; the block/mute-relative ones are not yet computed).
export const QuoteState = z.enum([
  'pending',
  'accepted',
  'rejected',
  'revoked',
  'deleted'
])
export type QuoteState = z.infer<typeof QuoteState>

// Who may quote a status (FEP-044f `interactionPolicy.canQuote`). Mastodon's
// vocabulary is exactly these three; there is no `following` value.
export const QuoteApprovalPolicy = z.enum(['public', 'followers', 'nobody'])
export type QuoteApprovalPolicy = z.infer<typeof QuoteApprovalPolicy>

// The quote *edge* on a quoting status — the bare quoted-status id plus the
// edge state, mirroring how `reply` is a bare id string (no embedded status).
export const StatusQuote = z.object({
  quotedStatusId: z.string(),
  quotedStatusUrl: z.string().nullable().optional(),
  state: QuoteState,
  authorizationUri: z.string().nullable().optional(),
  // The quoted post's author and, for a Bluesky post, its labels: what the
  // quote card needs to apply the viewer's label settings to it, as a post
  // in a feed does (the API status it fetches carries no labels).
  quotedActorId: z.string().nullable().optional(),
  quotedBlueskyLabels: z.array(BlueskyLabelSchema).optional()
})
export type StatusQuote = z.infer<typeof StatusQuote>

// The fediverse account a linked page credits through
// `<meta name="fediverse:creator">`, when this server already stores it (no
// fetch is made to find it) and it may be credited from the card's domain (see
// resolveLinkPreviewAuthors).
export const StatusLinkPreviewAuthorAccount = z.object({
  id: z.string(),
  username: z.string(),
  domain: z.string(),
  name: z.string(),
  iconUrl: z.string().nullable().optional()
})
export type StatusLinkPreviewAuthorAccount = z.infer<
  typeof StatusLinkPreviewAuthorAccount
>

// Mastodon's PreviewCard `authors` entry: `name`/`url` from the page's author
// meta ('' when it has none), `handle` the `user@domain` the page names.
export const StatusLinkPreviewAuthor = z.object({
  name: z.string(),
  url: z.string(),
  handle: z.string(),
  account: StatusLinkPreviewAuthorAccount.nullable()
})
export type StatusLinkPreviewAuthor = z.infer<typeof StatusLinkPreviewAuthor>

// The preview card for the first link in a status (Mastodon's PreviewCard).
// Cached per URL and shared between every status linking the same page, so this
// is a read-only projection of that cache rather than data owned by the status.
// Only cards that finished fetching are ever hydrated, which is why `title` is
// required here while it is nullable in the stored row.
export const StatusLinkPreview = z.object({
  url: z.string(),
  title: z.string(),
  description: z.string().nullable().optional(),
  type: z.string().optional(),
  siteName: z.string().nullable().optional(),
  authorName: z.string().nullable().optional(),
  authorUrl: z.string().nullable().optional(),
  imageUrl: z.string().nullable().optional(),
  imageWidth: z.number().nullable().optional(),
  imageHeight: z.number().nullable().optional(),
  publishedAt: z.number().nullable().optional(),
  // One entry when the page names a `fediverse:creator`, else empty. Optional
  // so status literals and fixtures that predate it stay valid.
  authors: StatusLinkPreviewAuthor.array().optional()
})
export type StatusLinkPreview = z.infer<typeof StatusLinkPreview>

const StatusBase = z.object({
  id: z.string(),
  publicId: z.string().nullable().optional(),
  actorId: z.string(),
  actor: ActorProfile.nullable(),

  to: z.string().array(),
  cc: z.string().array(),

  edits: Edited.array(),

  isLocalActor: z.boolean(),
  // 'bluesky' for a post synced from Bluesky (`statuses.network`); absent or
  // null for ActivityPub. Optional so existing status literals stay valid.
  network: z.literal('bluesky').nullable().optional(),
  // True on a Bluesky post (not a boost) whose author row belongs to an
  // account here: a hosted account's post, which a signed-out visitor may read
  // while the account is active (`isHostedBlueskyActorPublic`). Absent
  // otherwise.
  blueskyHosted: z.boolean().optional(),
  // The two halves of a grouped pair (getBlueskyPostPairs). On the fediverse
  // post, for every viewer: its Bluesky copy (`url` on bsky.app; `statusId`
  // and `path`, the copy's page here, once it is stored; both null for a
  // signed-out viewer). On the Bluesky copy, for a signed-in viewer only: its
  // fediverse post while it is stored and public. Optional so existing status
  // literals stay valid.
  blueskyCopy: z
    .object({
      url: z.string(),
      statusId: z.string().nullable(),
      path: z.string().nullable()
    })
    .optional(),
  fediverseCopy: z
    .object({
      statusId: z.string(),
      url: z.string(),
      path: z.string().nullable()
    })
    .optional(),

  createdAt: z.number(),
  updatedAt: z.number()
})

export const StatusNote = StatusBase.extend({
  type: z.literal(StatusType.enum.Note),
  url: z.string(),
  text: z.string(),
  // Pre-rendered, two-pass sanitized HTML (with Markdown and custom emojis
  // already applied) computed on the server during hydration so client
  // components pass it straight into `cleanClassName`.
  sanitizedHtml: z.string().optional(),
  summary: z.string().nullable().optional(),
  // Explicit "mark media as sensitive" flag. Independent of `summary`: a status
  // can be sensitive without a content warning, and Mastodon also forces
  // sensitive=true whenever a spoiler/summary is present (applied in the
  // Mastodon serializer, not here). Optional so existing status literals and
  // remote notes that predate the field remain valid; treated as false/null.
  sensitive: z.boolean().optional(),
  // ISO 639 Part 1 two-letter language code, or null when unknown.
  language: z.string().nullable().optional(),
  // Content-detected language (ISO 639-1), stored separately from the
  // declared `language` above. Populated by lib/services/language-detection
  // and used to widen the Translate gate when the two disagree (e.g. a post
  // declared "en" whose content is actually Thai). Null/absent when
  // detection hasn't run yet or was inconclusive.
  detectedLanguage: z.string().nullable().optional(),
  // The registered OAuth client (Mastodon "application") that authored the
  // status, when it was created via an app token. Null/absent for statuses
  // created through the web session. Optional so existing status literals and
  // remote notes that predate the fields remain valid.
  applicationName: z.string().nullable().optional(),
  applicationWebsite: z.string().nullable().optional(),
  reply: z.string(),
  replies: z.looseObject(StatusBase.shape).array(),
  totalReplies: z.number().optional(),

  actorAnnounceStatusId: z.string().nullable(),
  isActorLiked: z.boolean(),
  isActorBookmarked: z.boolean(),
  // The viewer's own private bookmark folder for this status (null when the
  // viewer has not bookmarked it or left it unfiled). Hydrated per viewer and
  // never federated. Optional so existing status literals stay valid.
  bookmarkFolderId: z.string().nullable().optional(),
  // Bluesky reply limits belong to this viewer's request.
  blueskyReplyDisabled: z.literal(true).optional(),
  // A Bluesky post's labels (lib/utils/blueskyLabels.ts), stored with the
  // shared post and applied per viewer when it renders. Absent on other posts
  // and on Bluesky posts stored before labels were kept.
  blueskyLabels: BlueskyLabelSchema.array().optional(),
  totalLikes: z.number(),
  totalShares: z.number().default(0),
  // Emoji-reaction rollups in first-reaction order, with `me` relative to the
  // viewer. Hydrated alongside the like/bookmark state so the shared Post
  // components can render chips without a per-post request. Optional rather than
  // defaulted: a defaulted array is required on the *output* type, which would
  // force every existing status literal and fixture to declare it.
  reactions: StatusReaction.array().optional(),

  attachments: Attachment.array(),
  tags: Tag.array(),
  fitness: StatusFitnessFile.optional(),

  // The quote edge (this status quotes another). Liberal/optional so existing
  // status literals and non-quoting statuses remain valid; StatusPoll inherits
  // it, StatusAnnounce (extends StatusBase) correctly does not.
  quote: StatusQuote.nullable().optional(),
  // The link preview card, when this status has an eligible link that resolved.
  // Optional/nullable for the same reason `quote` is: every existing status
  // literal and fixture predates it.
  linkPreview: StatusLinkPreview.nullable().optional(),
  // Who may quote THIS status. Stored in the content JSON blob, not a column;
  // defaults to `public` at consumption when absent.
  quoteApprovalPolicy: QuoteApprovalPolicy.optional(),
  // True on a status created as a hidden local-only record because the
  // account was moved at the time (a fitness import's backing status).
  // Stored in the content JSON blob, not a column. Optional so existing
  // status literals and statuses that predate the marker remain valid.
  createdWhileMoved: z.boolean().optional(),
  // True on a fitness file's post and on an imported one until it first leaves
  // this server, see clearCreatedUnsent. Stored like `createdWhileMoved`; a
  // status from before the marker does not have it.
  createdUnsent: z.boolean().optional(),
  // True from before a job changes the route map until an Update is queued,
  // see sendRouteMapUpdate. Stored like `createdWhileMoved`.
  routeMapUpdateOwed: z.boolean().optional(),
  // The owner's cross-post of this status to their linked Bluesky account.
  // Hydrated only for the status's own author (never for other viewers), so
  // the web app can show its state. Optional/nullable so existing status
  // literals stay valid; null when the owner has no cross-post row.
  blueskyCrosspost: z
    .object({
      state: z.enum(['pending', 'posted', 'failed']),
      url: z.string().nullable(),
      error: z.string().nullable(),
      // When the copy was made (ms), so the composer can count down Bluesky's
      // edit window; null unless the copy is posted and edits are sent to it.
      editWindowStart: z.number().nullable().optional(),
      // The one edit sent to the copy, if any (bluesky_post_edits.state), and
      // when it is `skipped` or `not_shown`, why the copy takes no edit.
      editState: z
        .enum(['pending', 'sent', 'shown', 'not_shown', 'skipped'])
        .nullable()
        .optional(),
      editReason: z.string().nullable().optional()
    })
    .nullable()
    .optional(),
  // The viewer's own Bluesky post while Bluesky may still take its one edit
  // (its first five minutes, the link allowed to send edits): when that window
  // opened (ms) and what became of the edit. Hydrated only for that viewer.
  blueskyOwnEdit: z
    .object({
      editWindowStart: z.number(),
      editState: z
        .enum(['pending', 'sent', 'shown', 'not_shown', 'skipped'])
        .nullable(),
      editReason: z.string().nullable()
    })
    .nullable()
    .optional()
})
export type StatusNote = z.infer<typeof StatusNote>

export const StatusPoll = StatusNote.extend({
  type: z.literal(StatusType.enum.Poll),
  choices: PollChoice.array(),
  endAt: z.number(),
  pollType: z.enum(['oneOf', 'anyOf']).default('oneOf'),
  // Mastodon poll[hide_totals]: per-option tallies stay hidden until the poll
  // expires. Optional so existing rows/literals default to false.
  hideTotals: z.boolean().optional(),
  // The origin's `updated` of the last Update(Question) applied to a remote
  // poll, so an older one redelivered later is ignored. Stored in the content
  // JSON blob; absent on local polls and before the first explicit Update.
  remoteUpdatedAt: z.number().optional(),
  votersCount: z.number().optional(),
  voted: z.boolean().optional(),
  ownVotes: z.array(z.number()).optional()
})
export type StatusPoll = z.infer<typeof StatusPoll>

type StatusBaseData = z.infer<typeof StatusBase>

export type StatusAnnounce = StatusBaseData & {
  type: 'Announce'
  originalStatus: Status
}

export const StatusAnnounce: z.ZodType<StatusAnnounce> = StatusBase.extend({
  type: z.literal(StatusType.enum.Announce),
  originalStatus: z.lazy(() => Status)
})

export type Status = StatusNote | StatusPoll | StatusAnnounce
export const Status: z.ZodType<Status> = z.lazy(() =>
  z.union([StatusNote, StatusPoll, StatusAnnounce])
)

export const EditableStatus = z.union([StatusNote, StatusPoll])
export type EditableStatus = z.infer<typeof EditableStatus>

// Helper to extract actor ID from attributedTo which can be a string or object
// Some ActivityPub implementations (like Friendica) return an object instead of a string
const getActorIdFromAttributedTo = (
  attributedTo: string | { id: string } | unknown
): string => {
  if (typeof attributedTo === 'string') {
    return attributedTo
  }
  if (
    typeof attributedTo === 'object' &&
    attributedTo !== null &&
    'id' in attributedTo &&
    typeof (attributedTo as { id: unknown }).id === 'string'
  ) {
    return (attributedTo as { id: string }).id
  }
  throw new Error(
    `Invalid attributedTo format: ${JSON.stringify(attributedTo)}`
  )
}

// Helper to extract URL from note.url which can be a string, array of strings,
// or array of Link objects (some ActivityPub implementations like Mastodon return arrays)
// Note: The TypeScript schema types url as string | null | undefined, but some
// implementations like Mastodon/ruby.social actually send arrays
const getCandidateUrlFromNote = (note: BaseNote): string | undefined => {
  // A Funkwhale Audio leads with its audio file; its status url is the page.
  if (note.type === 'Audio') return getStatusUrl(note)
  const noteUrl = note.url as unknown
  // Only an http(s) url may become the status `url`: it is served to clients
  // as a link target, and a remote note can put `javascript:` here.
  if (typeof noteUrl === 'string') {
    return isHttpUrl(noteUrl) ? noteUrl : undefined
  }
  if (Array.isArray(noteUrl)) {
    const firstUrl = noteUrl.find(
      (item): item is string => typeof item === 'string' && isHttpUrl(item)
    )
    if (firstUrl) {
      return firstUrl
    }
    // Some implementations return Link objects in the array
    const linkWithHref = noteUrl.find(
      (item): item is { href: string } =>
        typeof item === 'object' &&
        item !== null &&
        'href' in item &&
        isHttpUrl((item as { href: unknown }).href)
    )
    if (linkWithHref) {
      return linkWithHref.href
    }
  }
  return undefined
}

const getUrlFromNote = (note: BaseNote): string => {
  const candidate = getCandidateUrlFromNote(note)
  // A note's `url` is its identity on the surfaces that resolve a status by
  // url (reply threading, parent backfill, search permalinks), so a peer may
  // only name a url on its own origin. A cross-origin url would let the note
  // pre-empt another status; fall back to the note's own id.
  return candidate && isSameActivityPubOrigin(candidate, note.id)
    ? candidate
    : note.id
}

export const fromNote = (note: BaseNote): StatusNote => {
  const currentTime = Date.now()
  const attachments = getAttachments(note)

  const actorId = getActorIdFromAttributedTo(note.attributedTo)

  return StatusNote.parse({
    id: note.id,
    url: getUrlFromNote(note),

    actorId,
    actor: null,

    type: StatusType.enum.Note,

    text: getContent(note),
    summary: getSummary(note),
    // Resolve the note's declared language from its content/summary locale maps
    // so remote-fetched statuses (e.g. profile pages) carry it too. Without this
    // the Translate control never appears on those feeds, since it is gated on a
    // known source language. Federated/stored statuses get this via
    // createNoteJob/updateNoteJob; this is the same resolution for the
    // fetch-on-render path.
    language: getLanguage(note),
    // Content-detected language is NOT resolved here: this module's
    // StatusNote/Status types are imported throughout client components, and
    // language-detection statically pulls in tinyld's large N-gram tables.
    // Keeping any reference to it (even a dynamic import) out of this shared
    // module avoids that dependency leaking into client bundles. Callers that
    // need it for an ephemeral (not persisted) status — getActorPosts,
    // getRemoteStatus — attach it after calling fromNote.
    detectedLanguage: null,

    to: Array.isArray(note.to) ? note.to : [note.to].filter(identity),
    cc: Array.isArray(note.cc) ? note.cc : [note.cc].filter(identity),
    edits: [],

    reply: getReply(note.inReplyTo) || '',
    replies: [],

    attachments: attachments.map((attachment) => ({
      id: attachment.url,
      actorId,
      statusId: note.id,
      type: 'Document',
      mediaType: attachment.mediaType,
      url: attachment.url,
      width: attachment.width ?? undefined,
      height: attachment.height ?? undefined,
      blurhash: attachment.blurhash ?? null,
      thumbnailUrl: attachment.thumbnailUrl ?? null,
      name: attachment.name ?? '',

      createdAt: currentTime,
      updatedAt: currentTime
    })),
    tags: [],

    actorAnnounceStatusId: null,
    isActorLiked: false,
    isActorBookmarked: false,
    isLocalActor: false,
    totalLikes: 0,

    createdAt: (() => {
      const publishedTime = note.published
        ? new Date(note.published).getTime()
        : currentTime
      return Number.isNaN(publishedTime) ? currentTime : publishedTime
    })(),
    updatedAt: currentTime
  })
}

export const fromAnnounce = (
  announce: AnnounceStatus | ActivityPubAnnounce,
  originalStatus: StatusNote | StatusPoll
): StatusAnnounce => {
  const currentTime = Date.now()
  return StatusAnnounce.parse({
    id: announce.id,

    actorId: announce.actor,
    actor: null,

    type: StatusType.enum.Announce,

    to: Array.isArray(announce.to)
      ? announce.to
      : [announce.to].filter(identity),
    cc: Array.isArray(announce.cc)
      ? announce.cc
      : [announce.cc].filter(identity),
    edits: [],

    originalStatus,

    isLocalActor: false,

    createdAt: (() => {
      const publishedTime = announce.published
        ? new Date(announce.published).getTime()
        : currentTime
      return Number.isNaN(publishedTime) ? currentTime : publishedTime
    })(),
    updatedAt: currentTime
  })
}
