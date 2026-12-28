# Mastodon API Compatibility

Activity.next implements a large subset of the [Mastodon client API](https://docs.joinmastodon.org/api/)
so that standard Mastodon apps (Phanpy, Ivory, Ice Cubes, Elk, and others) can
sign in and operate against an Activity.next instance. Most endpoints behave
exactly as documented upstream.

This page is the durable reference for the places where Activity.next
**intentionally diverges** from Mastodon, the endpoints it **does not plan** to
implement, and the **extensions** it adds on top of the Mastodon surface. It is
not an exhaustive endpoint list — see the [Features](./features.md) for
the feature-level status.

> Keeping this page current is part of the definition of done: any change that
> closes, adds, or re-scopes one of the items below updates this page in the
> same pull request.

## Intentional divergences

These behaviors differ from stock Mastodon on purpose. Each is a deliberate
product or security decision, not a gap to be closed.

### Ids & pagination

- **Status and account ids are UUIDv7 strings, not numeric snowflakes.**
  Mastodon serializes `Status.id` and `Account.id` as decimal snowflake strings
  that happen to sort chronologically when parsed as numbers. Activity.next
  emits a UUIDv7 `publicId` — still time-ordered, but a UUID — on the `Status`
  and `Account` entities and on every field that references one:
  `in_reply_to_id`, `in_reply_to_account_id`, `mentions[].id`, the embedded
  `reblog` / `quote` statuses, `Relationship.id`, `Report.status_ids`,
  the admin entities, and the `max_id` / `min_id` /
  `since_id` pagination cursors in both the query parameters and the `Link`
  header (a cursor is just the id of an entity on the page). Treat them as
  opaque strings: do not parse, sort, or compare them numerically, and use the
  server's cursors for ordering. `uri` and `url` are unchanged and still carry
  ActivityPub URIs — an id is not a URL, and neither can be derived from the
  other.

  Every id form the instance has ever handed out stays accepted on **input**,
  indefinitely: a UUIDv7 `publicId`, the colon-encoded form
  (`domain:users:username`), the `apurl_` opaque form, and a raw ActivityPub
  URI all resolve to the same entity, so ids a client cached earlier keep
  working. In the other direction, a row that has no `publicId` — one
  written before the [Public ID Backfill](./maintenance.md#public-id-backfill),
  or a remote actor this instance does not store, such as a mention of an
  unknown account — keeps emitting the legacy colon form, so a client can still
  encounter both shapes. A URI the colon form cannot carry whole (a port, a
  colon in the path, a query such as WordPress's `?p=123`, or a fragment) is
  emitted as `apurl_` instead, since a `?` or `#` would end the id's URL path
  segment. Notification, report, and filter ids are their
  own row ids and are unaffected (notification ids are time-ordered UUIDv7s
  of their own, see the next item) — but a status or account these entities
  _reference_ is still a status or account id, and carries the `publicId` like
  any other: a filter's `status_id`, a `FilterResult`'s `status_matches`, a
  report's `status_ids`, a notification group's `status_id`. Nothing about
  federation changed: what is sent to and received from remote servers is still
  the ActivityPub URI.

- **Notification ids are time-ordered UUIDv7s, minted from the notification's
  `createdAt`.** Mastodon's notification ids are snowflakes that grow with time,
  and clients rely on it: Ivory sorts the notification list, and compares the
  `notifications` read marker, by id. `createNotification` therefore mints the
  id with `generatePublicId(createdAt)` — the same scheme as a status or
  account `publicId` — so v7 ids compare chronologically as plain strings, and
  for v7 ids the id order matches the server's `(createdAt, id)` page order.
  Do not go back to `crypto.randomUUID()`: a random v4 id put Ivory's
  notification list in a random order.

  Ids minted before the rewrite were rewritten by the
  `20261009163215_time_ordered_notification_ids` migration, which also
  repointed the stored `notifications` marker. A `notifications` marker left on
  a v4 id that names no notification at all (it was dismissed or cleared
  first) is reset to the highest UUIDv7 for the millisecond the marker was last
  written (`xxxxxxxx-xxxx-7fff-bfff-ffffffffffff`, the timestamp then every
  other bit set), so it still reads as "read up to then" instead of sorting
  above every new notification. A v4 id minted before the rewrite does
  **not** age out: a v4 id almost always sorts above every v7 id, so an
  id-ordering client pins it to the top of the list for good and may set its
  read marker to it, making every newer notification look read. The
  [Notification ID Rewrite](./maintenance.md#notification-id-rewrite)
  rewrites them (it repairs orphan markers the same way).

  As a backstop, `POST /api/v1/markers` only moves the `notifications` marker
  to:
  - a UUIDv7, stored lowercased;
  - one of the caller's own notifications, stored as given;
  - an all-digit epoch-ms value between 2000-01-01 and one day from now, which
    is stored as the highest UUIDv7 for that millisecond. This is what
    grouped-notification clients send back: Phanpy posts
    `'' + most_recent_notification_id`, which this server emits as epoch ms
    (see below).

  Any other `last_read_id` leaves the stored marker unchanged with no error: the
  response reports the stored marker, or omits the `notifications` key when
  none is stored. A client with a stale cache therefore cannot poison it.

  Ids a client cached before the rewrite no longer resolve — there is no alias
  from an old id to its new one, and notification ids have no legacy-form
  resolver. What such a client sees: a cached `min_id` or `since_id` returns
  empty pages with no `Link` header (an unresolvable lower-bound cursor ends
  pagination), so the client sees nothing new until it reloads from the top; a
  cached `max_id` is ignored and returns the newest page again, which a client
  may append to its list as duplicates; `GET` or dismiss of an old id is a
  404, as is `GET` of an `ungrouped-<old id>` group (dismissing one is a
  no-op). The remedy is a full refresh of the
  client's notification list (reloading it from the top, without a cursor).

- **An attachment has two client-visible ids.** `POST /api/v2/media` answers
  with the numeric `medias` row id, while a status's `media_attachments[].id`
  is the attachment row's own UUID — Mastodon has one id where this instance
  has two, because a media upload and its use on a post are separate rows here.
  `PUT /api/v1/statuses/:id` accepts **either** form in `media_ids` and
  `media_attributes[][id]`, resolving the UUID through the status's own
  attachments, so a client that only ever saw the status (a focal-point drag in
  Elk or Ivory) works. `POST /api/v1/statuses` (`media_ids`, including scheduled
  statuses) also accepts the attachment UUIDs of the author's own statuses
  deleted in the last 7 days (recorded in `deleted_attachment_media` on status
  deletion), so delete-and-redraft works when the underlying `medias` rows
  survive. Everything else (`PUT /api/v1/media/:id`, and attachment UUIDs older than 7 days or removed by
  an edit) still wants the upload id.

### Auth & apps

- **OAuth access tokens expire after about a week without use.** Mastodon
  access tokens do not expire by default. Activity.next issues a user access
  token for a 7-day window and slides it forward when an API request it
  authenticates is accepted (writing at most once a day), so a client in
  regular use stays signed in indefinitely while a token nobody presents for
  6–7 days ages out — the security property the window exists for. No refresh
  token is ever issued (`offline_access` is not a scope this server offers, and
  Mastodon clients would not use one), so the slide is what keeps clients
  signed in. Accordingly the `refresh_token` grant is not advertised in
  `grant_types_supported` by either discovery document, and the token endpoint
  answers it with `unsupported_grant_type`. App (`client_credentials`) tokens
  last one hour and do not slide.
  Configured in `lib/services/auth/constants.ts` and applied in
  `lib/services/guards/OAuthGuard.ts`; see
  [OAuth Access Token Sliding Expiry](architecture.md#agents-oauth-access-token-sliding-expiry).

- **`GET /oauth/userinfo` `sub` is the local account id, not the actor URI.**
  The OpenID Connect `userinfo` response uses the owning account (user record)
  id for `sub` so it matches the `sub` claim in the OIDC `id_token`. Actor-scoped
  profile fields (`profile`, `preferred_username`, etc.) remain sourced from the
  actor. Set in `lib/services/oauth/userinfo.ts`.

- **The legacy `follow` scope is not honored for granular follow actions.**
  Mastodon deprecated the aggregate `follow` scope in 3.5 in favor of
  `read:follows` / `write:follows` / `write:blocks` / `write:mutes`. Activity.next
  recognizes `follow` at registration for client compatibility but enforces the
  granular (or coarse `read`/`write`) scopes on the relevant routes.

### Statuses

- **`PUT /api/v1/statuses/:id` accepts `visibility`, and widening it drops the
  edit history.** Mastodon cannot change a posted status's visibility; this
  instance can. `status_history` rows record a prior version's text and media
  but not the audience it was written for, so when the new audience reaches
  anyone the old one did not (direct → public, followers-only → unlisted, a new
  mention on a non-public post), `updateNoteVisibility` deletes the status's
  history, and the route deletes it again after a combined visibility + content
  edit, whose content half snapshots the pre-edit (narrower-audience) version.
  A change between two publicly addressed audiences drops nothing — public ↔
  unlisted, or a mention added to a publicly addressed post (the full public IRI
  or `as:Public`, not a legacy row stored with the bare `Public` term) — because
  both already let anyone read the status, so the prior revisions were readable
  by the same people. Narrowing keeps the history.
  `GET /api/v1/statuses/:id/history` then returns only the current version.

- **Editing a local Note's text re-syncs mentions, hashtags, recipients and
  notifications alongside custom emoji.** When `text` is supplied to
  `updateNoteFromUserInput`, mention tags (recomputed with create's reply and
  direct-thread rules against the status's current visibility) and hashtag tags
  are replaced before the status is re-read and `SEND_UPDATE_NOTE` is queued.
  Newly mentioned actors are appended to the status's recipients the way create
  addresses them (`to` on direct statuses, `cc` otherwise; self-mentions are
  skipped) via `updateNoteVisibility`, while removed mentions lose their `tag`
  row but keep their recipient row as silent recipients (access is not revoked
  by an edit, matching Mastodon). A stored mention tag whose account the new
  text still names is kept even when its webfinger lookup fails, so a transient
  resolution error does not drop it. The same step gives a post stored when
  hashtags were ASCII only its whole tag: until its text is edited, a cut tag
  (`#Eisv` for `#Eisvögel`) stays stored, although the shown text links the whole
  one. Hashtag counters move by the multiset diff
  only when the status is publicly addressed (`isPubliclyAddressed`, the same
  rule Create, Update and Delete use), the union of old and new hashtag names is
  reindexed in hashtag search, and local eligible accounts newly mentioned by
  the edit receive a `mention` notification (never `reply`) with push/email
  alerts — only when the status's final `to`/`cc` addresses them, so an
  inherited direct-thread recipient the edit does not address is not notified.
  The tag inserts and the counter move are best-effort so a failure never fails
  the edit, and notifications are deduplicated against both the pre-edit
  mention tags and any existing `mention:<statusId>` notification.

- **A status's `card` is populated.** When a status contains a link, the server
  fetches that page once, extracts its OpenGraph/Twitter-card metadata and
  serves it as the [PreviewCard](https://docs.joinmastodon.org/entities/PreviewCard/)
  in `Status.card`. On local `POST /api/v1/statuses` and `PUT /api/v1/statuses/:id`,
  fresh cache hits and fast hosts within the bounded inline fetch deadline
  return the resolved `card` immediately in the response (and edits that replace
  or remove the link clear stale `card: null` immediately), while slower hosts
  fall back asynchronously to a background job. Two fields are always empty, deliberately: `html` and
  `embed_url` (this server does not consume oEmbed, and emitting remote-authored
  markup for clients to inject buys nothing), and `blurhash` is null because
  thumbnails are served from the origin rather than stored locally. The
  first-party web UI's YouTube player is no exception to that: it derives its
  embed URL in the browser from `card.url`, so a client reading these two fields
  still sees them empty. A boost
  (`reblog`) carries `card: null` at the top level; the card is on the wrapped
  status. Fetching can be turned off entirely by an admin under
  Admin → Network → Lookups (Fetch link previews), in which case `card` stays null for new
  statuses. `card.authors` is the page's `fediverse:creator` credit (an empty
  list when it names none): `name` and `url` from the page's author meta, and
  `account` the credited Account only when that account is already stored here,
  lists the card's domain in its attribution domains and may be shown (not
  moved, suspended, deleting or on a suspended domain), otherwise null.

- **`GET /api/oembed` emits the embed snippet, not an iframe.** For a post hosted
  here, `html` is the same `blockquote` + `embed.js` snippet the web UI's
  "Embed post" copies (see [Post Embeds](architecture.md#post-embeds)), with a
  `height` of 320 (within `maxheight`); the script swaps it for an iframe of
  `/embed/@user/<id>`. A local post whose author is suspended, disabled,
  unconfirmed, deleting or moved is a 404. Any other post gets a static
  `blockquote` linking to its
  page. The provider resolves only this instance's own public or unlisted
  status URLs (including on configured trusted hosts). Local profile and status
  pages carry `<meta name="fediverse:creator">` with the author's handle.

- **Quote approval is consent-gated (FEP-044f) and has no manual-approval
  queue.** Quote posts (Mastodon 4.5) are supported end to end — `quoted_status_id`
  and `quote_approval_policy` on `POST /api/v1/statuses`, the `quote` sub-entity,
  `quote_approval` and `quotes_count` on the Status entity, `GET /api/v1/statuses/:id/quotes`,
  `POST /api/v1/statuses/:id/quotes/:quoting_status_id/revoke`, and
  `PUT /api/v1/statuses/:id/interaction_policy` — with a few deliberate limits.
  Approval is driven by the FEP-044f handshake (`QuoteRequest` → `Accept` + a
  hosted `QuoteAuthorization` stamp; revocation is a `Delete` of that stamp), so
  the policy vocabulary is `public` / `followers` / `nobody` and `quote_approval.manual`
  is always empty (there is no held-for-review queue). For a `followers`-policy
  status, `quote_approval.current_user` reflects the follower relationship — a
  non-author viewer sees `automatic` when they are an accepted follower of the
  author and `denied` otherwise (an anonymous viewer still sees `unknown`); the
  verdict is resolved in one batched follow query per page, so it adds no N+1.
  An inbound quote that arrives with a valid `quoteAuthorization` stamp is
  accepted even when the quoted post is not already stored locally: the quoted
  note is fetched (instance-signed, like the boost path) so the stamp can be
  verified against its author and the quote card can embed the content. Fetching
  only makes the author knowable — the stamp's three-field match against that
  author is still what grants approval. An approval is honored on whichever
  activity carries it: the quoted author's `Accept` (whose `object` is the
  `QuoteRequest`, never a `Follow`), or a later `Update` in which the quoter
  re-federates the note now bearing the stamp. Both settle a `pending` edge
  through the same one-way state machine, so a re-derived `pending` can never
  downgrade one already accepted. Legacy Fedibird (`quoteUri`)
  and Misskey (`_misskey_quote`) quotes carry no stamp, so they are stored and
  rendered as unapproved (`pending`) rather than as embedded quotes, matching
  Mastodon 4.5's treatment of stamp-less quotes. Revoking approval fans the stamp
  `Delete` out to the quoting author's inbox **and** every named (`to`/`cc`)
  recipient of the quoting note, so third-party servers that saw the quote honor
  the revocation (FEP-044f); every copy stays signed by the quoted author, which
  is what the receiving side requires. Changing a status's quote policy via
  `PUT …/interaction_policy` is not treated as an edit (it never sets
  `edited_at`). The v2 instance entity advertises `api_versions.mastodon: 7` so
  Mastodon 4.5 clients enable their quote UI (streaming stays unadvertised —
  `configuration.urls.streaming` is empty, so no streaming capability is
  claimed). It stays at 7 even though it carries the newer fields apps read
  (`configuration.accounts.max_display_name_length`, `max_note_length`,
  `max_profile_fields`, `profile_field_name_limit`, `profile_field_value_limit`,
  `media_attachments.description_limit` and `thumbnail.description`): version 10
  promises the Collections API, which this server removed. Quote cards render
  only for **stored** statuses: a live
  remote-profile view (`getActorPosts` / `fromNote`, which builds unstored
  ephemeral statuses that carry no quote edge) omits quote rendering — those
  posts show their quote once actually ingested and stored. When a user creates
  a quote referencing a remote status URL that is not yet stored locally (e.g.
  from the web composer or Mastodon API), `resolveQuoteForCreate` delegates to
  `fetchQuoteTargetForCreate` (`lib/services/quotes/fetchQuoteTargetForCreate.ts`)
  to fetch, verify, and store the unstored note or poll on demand (signed by the
  instance actor), with `skipQuoteResolution: true` to bound quote fetch recursion
  to 1 hop. Configured under `lib/services/quotes/`, `lib/actions/*Quote*`, and
  `app/api/v1/statuses/[id]/quotes|interaction_policy`.

### Timelines & trends

- **`GET /api/v1/trends/links` intentionally returns `[]`.** Activity.next
  stores link preview cards (see below), but it does not compute trend rankings
  over them — this is a personal server, where "what is trending" over one
  account's timeline is not a meaningful number. Trending hashtags
  (`/api/v1/trends/tags`) and statuses (`/api/v1/trends/statuses`) are fully
  implemented.

- **Home takes Mastodon 5.0's filters.** `GET /api/v1/timelines/home` (and
  `main`) reads `exclude_direct`, `exclude_reblogs`, `exclude_quotes` and
  `exclude_replies` (`true` or `1`), applied to each batch before the
  viewer's blocks, mutes and filters (`lib/services/timelines/homeExcludeFilter.ts`),
  so a page still fills to `limit`. Each looks at the entry itself: a boost
  is only a reblog, whatever it boosts. `exclude_replies` keeps a reply to
  the author's own post (a thread), as on account statuses; a reply whose
  parent is not stored here is left out. The other feeds ignore them.
  Home (both feeds, web and API) also always leaves out the reposts of an
  account followed with `reblogs: false`, including the ones already in Home
  when it was turned off (`hiddenRepostFilter.ts`); new ones are not inserted
  at all. The web sets it from a profile's or a repost's ⋯ menu ("Hide
  reposts from …"), and the profile's bell sets `notify`, both through
  `POST /api/v1/accounts/:id/follow`, which updates an existing follow.
  `api_versions.mastodon` stays 7: version 10 promises Collections, which
  are not served here. The web Home (`format=activities_next`) also follows
  the viewer's Reading switches in Settings › Posting & reading, Mastodon
  5.0's appearance settings: Show my own posts in Timeline (`readingShowOwnPosts`,
  on) and Show my own reposts in Timeline (`readingShowOwnBoosts`, off), applied
  the same way (`getReadingExcludes`, used by the timeline route and the Home
  page's first page alike); Mastodon apps keep their own Home. Show interaction counts in
  feeds (`readingShowCounts`, on) hides the reply, boost and like numbers on
  the web's action buttons, never the buttons; a post's own page
  (`StatusThread`, and the activity page's `StatusBox`, both wrapped in
  `AlwaysShowCounts`) always shows them.

- **Home shows a post and its Bluesky copy once.** While a fediverse post and
  its Bluesky copy are a grouped pair (the author still holds the DID it was
  posted to, `getBlueskyPostPairs`), the one mixed Home (the web's All view and
  `GET /api/v1/timelines/home` / `main` for Mastodon apps) shows the fediverse
  post and drops the copy, but only when the post is in the same Home for this
  viewer (`getHomeTimelineStatusIds`: its row, exclusive lists applied) and
  survives the same domain-block, block, mute, moderation and hide filters;
  grouping runs after those filters (`dropGroupedBlueskyCopies` in
  `lib/services/timelines/blueskyPairGrouping.ts`, called by
  `getFilteredStatusPage` only when its caller passes a membership check).
  Otherwise the copy shows: Noor muting `@maya@example.com` while following
  her Bluesky account sees the copy, and blocks and mutes stay per network.
  The post is looked up by id, so the pair is served once whichever page each
  half lands on; a dropped copy can still be the last scanned row, and its
  `publicId` is a valid `max_id`, `min_id` or `since_id`. The Fediverse and
  Bluesky views (`?network=`), the direct, list and public feeds do not
  group. The entry shows and acts on the fediverse post (its counts, Like,
  Boost, Reply); the post carries `blueskyCopy` (`url` on bsky.app, and for a
  signed-in viewer `statusId` and `path` of the copy here once stored; a
  signed-out visitor gets only the bsky.app `url`) and, for a signed-in
  viewer, the copy carries `fediverseCopy` (the post's `statusId`, `url` and
  `path`) while the post is stored and public, batched once per page in
  `buildStatusHydrationContext` (an unbatched read looks up its one status). The web shows them as a grey
  "Also on Bluesky" chip after the time, and an "Also on the fediverse" chip
  after the copy's original-post icon, each opening the
  other half: its page here when it has a `path`, and when it has no
  page here (no `path`: not stored here, no public id, or a signed-out
  viewer) in a new tab outside this app (the copy on bsky.app, the fediverse
  post's own `url`). Mastodon apps get
  neither field. A split or an unlink shows the two apart again on the next
  read. Suspending the profile removes both halves from Home, for a hosted
  account and an outside link alike (see Who a hosted account belongs to).

- **`GET /api/v1/timelines/direct` is retained.** Mastodon removed this endpoint
  in 3.0 in favor of conversations, but Activity.next keeps it for legacy clients.
  The first-party UI uses `/api/v1/conversations` for threaded direct messages;
  the `direct` timeline is served by the shared `timelines/[timeline]` handler.

- **Timeline context and `format=activities_next`.** Standard Mastodon requests
  to `GET /api/v1/timelines/:timeline` receive a flat JSON array of Mastodon Status
  entities with pagination Link headers. When requested with query parameter
  `format=activities_next`, the endpoint returns a JSON payload
  `{ statuses, context, nextMaxStatusId, prevMinStatusId }`. `context` provides
  safe, viewer-scoped reply parent previews, conversation groupings, and thread
  indicators used by the first-party web UI to render grouped timelines while
  leaving standard Mastodon client responses completely unmodified.

- **Status thread context and traversal boundaries.**
  `GET /api/v1/statuses/:id/context` returns `{ ancestors, descendants }` using the
  standard Mastodon response schema and `thread` filter context annotations. The
  underlying `getStatusContext` service is shared with native server components,
  resolves both database UUIDs and URL aliases, enforces viewer visibility/block
  predicates, and bounds iterative ancestor and descendant traversal.
  - **Each status is filtered on its own, as in Mastodon.** A reply the viewer
    may not see — unreadable to them, by an actor they block or mute, or from a
    domain they blocked (`getActorDomainBlocks` + `filterDomainBlockedStatuses`,
    read once per call and applied to ancestors and descendants alike) — is left
    out, but the walk still steps through it, and each reply below it is returned
    if it passes its own check. The client shows such a reply with "Prior reply
    is unavailable" (`parentUnavailable` in `threadModel.ts`).
  - The walk steps through hidden replies with `getStatusReplyRefs` (ids, urls
    and `createdAt` only, **no visibility predicate**; never serve its rows) and
    reads the replies it may return through `getStatusReplies` with the viewer's
    SQL scope, then `filterReadableStatuses` on top, so a hidden reply is never
    hydrated.
  - Bounds: the descendants limit (60 signed out, 4096 signed in, 60 on the post
    page and up to 500 through the web thread route below), a visit budget of `DESCENDANTS_VISIT_FACTOR` (3) replies visited per
    descendant the limit allows, and, for a signed-out viewer, Mastodon's depth
    limit `ANONYMOUS_DESCENDANTS_DEPTH_LIMIT` (20 levels below the opened status).
    A reply counts against the budget when the walk reaches it, not when it is
    read: each status's replies are read in pages that start at 4, double up to
    64 and never exceed what the budget has left, so a wide status (hundreds of
    direct replies) does not spend the budget before the walk goes down. A
    reply already walked counts again when it is read again (a cycle), and each
    id or url is passed to a replies read only once, so many statuses carrying
    the same author-supplied url read its replies once. Whether a reply was
    already walked is decided by id alone, never by url, and siblings keep the
    database's `(createdAt, id)` order across pages.
  - Before the depth-first fill, the opened status's author's own self-thread
    (each part the earliest visible reply by that author to the previous part,
    read with `getStatusReplies({ actorId })`) is reserved, so earlier side
    branches cannot push the author's part 2 out of the limit. Descendants are
    still returned in depth-first pre-order, oldest first with an id tie-break.
  - `hasMoreDescendants` is true when a visible reply was left out by the limit,
    when a visible reply sits just below the anonymous depth limit, or when the
    visit budget ran out with replies still unvisited. That last case is true
    even if every unvisited reply turns out to be hidden from the viewer: the
    walk cannot tell without visiting them, and the flag drives a "Load more"
    control, so it errs towards offering one.
  - `hasMoreAncestors` is true when the ancestors limit cut the chain and the
    last loaded ancestor names a parent that exists and is not a cycle. The
    parent's visibility is not checked (a hidden parent with visible ones above
    it still counts), which reveals no more than that ancestor's own reply
    target already does.
  - The Mastodon route (`GET /api/v1/statuses/:id/context`) returns only
    `{ ancestors, descendants }`; neither flag is exposed there.

### Search operators

Post search (`GET /api/v2/search` with `type=statuses` or no type, and the web Search page) reads Mastodon's operators (`parseSearchQuery` in `lib/services/search/parseSearchQuery.ts`):

- `from:me`, `from:user` (an account on the requested domain), `from:@user@domain` or `from:user@domain`, matched case-insensitively, with the domain read as a host (punycoded, a non-default port kept, as `actors.domain` stores it);
- `has:media` (an image, video or audio attachment, a fitness post's route map included), `has:image`, `has:video` (a Bluesky video too), `has:audio`, `has:poll`, `has:link` (the post has the link its preview card is made for) and `has:embed` (that card was fetched);
- `is:reply` and `is:sensitive` (marked sensitive or carrying a content warning);
- `language:<code>`, the language the post declares, else the one detected from its text;
- `before:`, `after:` and `during:` with a `YYYY-MM-DD` date, read as a UTC day: `before:` is earlier than that day, `after:` is later than it, `during:` is within it;
- `in:all` (the default) and `in:library` (see Post search scope below);
- `"an exact phrase"`, and `-` before a word, a phrase or an operator to leave it out (`-is:reply`, `-has:media`).

Operator names are case-insensitive. An unknown operator, or one with a value it does not take (`foo:bar`, `before:yesterday`), is searched as plain words, as Mastodon does. A query of operators alone (`from:me has:media`) returns the matching posts, a post with no text among them (every Note and Poll has a search document, empty when it has no text; `yarn search:reindex` adds them for older posts); one of exclusions alone matches nothing. Excluded words match whole words, while searched words match as prefixes. Words, phrase words and operators together count towards the query's token cap (`lib/utils/searchQueryLimits.ts`). The accounts and hashtags results search the plain words only, and are empty when a query holds no plain words. A query with an operator is never resolved as a remote URL.

### Post search scope

Post search finds the viewer's library, the posts they wrote, liked, bookmarked or were mentioned in, and, as Mastodon 4.2 does, the public posts of authors who opted in to search (`indexable`), local or remote; `in:library` keeps to the library. A public post is one addressed to Public in `to`: unlisted, followers-only and direct posts are never found through someone's opt-in. `indexable` is read from the author's actor row at query time, so an opt-out hides their posts at once and an opt-in includes their older public posts. The public part leaves out authors the viewer blocks or who block the viewer (as every result does), authors the viewer mutes while the mute lasts, suspended, silenced or deleting accounts, authors on a domain the viewer blocks, and authors on a domain the instance suspends or silences (`*`, the domain, or a `*.parent` rule's subdomains, on the host without its port), all in the query so a busy blocked domain cannot crowd out a page. The search route then re-checks every result, a URL resolved with `resolve=true` included, with the federation policy's own matching (`filterSearchStatuses`), which also sees the host of an author's id when the author is stored under another handle domain: the viewer's domain blocks drop any result, and an instance suspend or silence rule drops a result outside the viewer's library (written, liked, bookmarked or mentioning them). A `noop` exception under a wildcard rule is not honoured by the query, which hides those posts. Status search stays signed-in only.

`indexable` defaults to off. A local account turns it on with Settings → Privacy → "Include my public posts in search results" or `PATCH /api/v1/accounts/update_credentials` with `indexable`; the Mastodon `Account` entity reports it, the actor document carries it (`"indexable": "toot:indexable"` in the context), and a change federates an `Update(Person)`. A remote actor's flag is stored from its actor document when it is recorded or refreshed; a document without the flag reads as off.

### Post search order

`GET /api/v2/search` returns posts newest first, as Mastodon does, and pages them with `max_id`/`min_id` or `offset`. A non-Mastodon `sort` parameter changes that: `sort=relevance` (what the web Search page's Top sends) ranks the matches; any other value, or none, is newest first. Relevance ranks only the newest 500 matches (`RELEVANCE_CANDIDATE_LIMIT` in `lib/database/domains/search/statuses.ts`), so its cost stays bounded however many posts match, at the price that an older post past those 500 is not ranked. Each match's text score (SQLite `bm25` over the FTS5 table, PostgreSQL `ts_rank_cd` over the same `to_tsvector('simple', …)` and tsquery the match uses) is divided by `1 + age / 30`, the age in days counted from the newest candidate; the blend is a product, so recency weighs the same against either database's score scale. Ties go to the newer post, then the larger id. A ranked search pages with `offset` only (`max_id` and `min_id` are ignored), and a query with no word or phrase (operators only) is returned newest first.

### Media

- **Image uploads accept JPEG, PNG, WebP, GIF and AVIF** on both synchronous
  endpoints and presigned completion, as advertised by both instance endpoints.
  Avatar/header uploads accept the same formats. HEIC/HEIF receive the normal
  `422 { error }` response: bundled libvips supports AV1/AVIF, not HEVC/HEIC.
  Stored bytes are not the uploaded ones: a still image without real
  transparency is stored as baseline JPEG (PNG when it has a non-opaque pixel),
  so the media entity's `mime_type`, `url` and `preview_url` describe the stored
  encoding. GIF/WebP animations remain animated WebP images with JPEG
  first-frame previews.
  Local animated images are `type: "image"`; `gifv` here denotes an animation
  in a video container. AVIF is capped at 40 million single-frame pixels
  (libheif cannot shrink-on-load), refused with the same `422 { error }`.
  Both upload paths meter the **stored** (re-encoded) bytes against the
  per-file limit and the account quota, and record the auto-oriented
  dimensions. `POST /api/v1/media/:id/describe` and
  `/subject-suggestions` refuse a pending (unverified presigned) upload with
  `422 { error }` before reading the bytes. See
  [image processing](architecture.md#media--file-storage)
  for size limits, content validation and EXIF privacy.

- **An attachment this instance cannot describe is `type: "unknown"`, never a
  `null` entry.** Animated clips with resolved `playbackType: "gifv"` are served
  as `type: "gifv"`; unresolvable media or an `audio/mp4` upload without stored
  duration falls back to `unknown`, carrying the id, url, description and blurhash.
  Timelines batch-enrich unclassified video attachments on read (with bounded
  concurrency, per-page limits, and a deadline guard) and persist resolved
  classifications, so timeline feeds and status detail pages both serve `type: "gifv"`
  consistently on first read. The write is scoped to the attachment's own status
  (`updateAttachmentPlayback` takes `statusId`), and a status the detail page
  live-fetched rather than read from the database is enriched in memory only: its
  attachment ids are whatever the remote document says, so persisting against
  them would let any remote note rewrite another status's attachment rows.
  This is not cosmetic: `media_attachments` is an array of MediaAttachment, so a `null`
  entry failed the entity's own validation and took the entire status off the
  API — dropped from timelines as un-hydratable, an error on a single-status
  GET — while the web UI still rendered it. The id matters as much as the type:
  an entry a client cannot name is one it cannot preserve through an edit.

- **Media processing is synchronous.** `POST /api/v2/media` always returns
  `200 OK` with a fully-processed attachment; it never returns `202 Accepted`
  with an unprocessed placeholder the way Mastodon does for large uploads.
  Activity.next processes uploads inline. Clients that poll `GET /api/v1/media/:id`
  after a `202` still work — they simply receive the finished attachment on the
  first read. (An asynchronous, presigned direct-to-storage upload path exists as
  an extension; see below.)

### Reactions

- **A remote reaction is not a favourite.** Mastodon has no reaction concept, so
  a Misskey `Like` carrying an emoji is stored as an emoji reaction, not an
  ordinary favourite: no `likes` row, no favourites-count movement.
  `favourites_count`/`favourited` therefore count exactly local favourites plus
  plain remote `Like`s. Reactions federated before this rule stay favourites —
  they are indistinguishable from genuine ones in storage, so there is no
  backfill.

### Notifications

- **A block, or a mute with notifications on, suppresses every notification
  from that account.** `createNotificationWithPolicy` is the single seam all
  notification creation goes through, and it drops a notification whose source
  has blocked or been blocked by the recipient, or whom the recipient muted with
  `notifications: true` — follows, follow requests, mentions, replies,
  favourites, boosts, quotes alike. Notifications
  an account raises for itself (activity imports, gear reminders, a poll's own
  author) are exempt.

- **A notification carries its post only while the recipient may read it.**
  The post is fetched with `visibleToActorId` for the v1 and v2 APIs,
  notification requests and the web page. For one made followers-only or
  direct after the notification, or whose author has since removed the
  recipient, v1 and the web page keep the notification without its post, and
  v2 drops the group, which needs a `status_id`.

- **`status`, `poll`, `update` and `admin.report` are stored as `status`,
  `poll`, `update` and `admin_report`** and served under Mastodon's names in
  v1, the grouped v2 API, `types[]`/`exclude_types[]` (`status` also covers the
  account's own notices it already stood for) and Web Push alerts
  (`notificationTypeMapping.ts`). As Mastodon's `NotifyService`, `status`,
  `poll` and `admin.report` skip the notification policy (a block or a
  notification mute still stops them); `update` goes through it. A keyword
  filter that hides the post hides the notification, as for every type that
  carries a status. Email for `status`, `poll` and `update` is off until the
  member turns it on in Settings › Notifications, as it is for favourites,
  reposts and reactions; `admin.report` emails by default
  (`notificationChannelDefaults.ts`). Push is on for all four.
  - **`status` (post alerts)** follows Mastodon's `FeedInsertWorker#notify?`:
    `notifyPostAlert` runs once a new post is stored (local, from the inbox, or
    a fitness post at its first publish), for each local account that follows
    the author with `notify` on; a local post queues it as a
    `NotifyPostAlertJob` when anyone has alerts on, and each email is rendered
    only when it is sent. A repost, a direct post, a reply to someone
    else (a thread of the author's own replies alerts) and a post older than
    Mastodon's six-hour real-time window (a backfilled or fetched post) alert
    no one, and neither does a post the follower would not get in Home: one
    they cannot read, from an account they muted (any mute) or a domain they
    blocked, or outside the languages the follow is limited to.
  - **`poll`** goes, as Mastodon's `PollExpirationNotifyWorker`, to every
    local account that voted and to a local author, once the deadline has
    passed. There is no expiry sweep: each deadline queues one delayed
    `NotifyPollEndedJob` (job id from the poll and its `endAt`), from a local
    poll's create or edit, from each local vote (the only time a remote poll's
    local voters are known) and from a remote poll whose `endAt` moved. The job
    carries its deadline and does nothing unless the poll still has it and it
    has passed, and the `poll:<hash>` group key keeps a second run from
    notifying anyone twice. The author is the source, so the
    author's own row reads "Your poll has ended".
  - **`update`** goes, as `FanOutOnWriteService#notify_about_update!`, to the
    local accounts that reposted a post when its content is edited (text,
    summary, poll options); an edit of only its policy or tallies notifies no
    one, nor the author's own repost. `poll` and `update` also skip, as
    `DismissCondition#domain_blocking?`, a recipient who blocked the source's
    domain and does not follow the source.
  - **`admin.report`** goes to one profile per admin account (the default one)
    when a report is filed here or arrives as a `Flag`, never to the reporter
    or the reported account. As `ReportService#notify_staff!`, nothing is sent
    while another unresolved report about the same account is open. Its
    `report` field (v1 and grouped v2) is the Report entity; the `report:<id>`
    group key finds it, and a notification whose report is gone is left out.
    Only a viewer who is an admin now (`isActorActiveAdmin`, the predicate
    `getAdminFromSession` uses) gets these rows: for anyone else the type is
    left out of every list, single read and unread count, web and API.

- **Grouped notifications' `most_recent_notification_id` is a synthesized
  integer, not a resolvable id.** In the `GET /api/v2/notifications` response
  (and the single-group `/:group_key` variant), Mastodon serializes
  `most_recent_notification_id` as the numeric notification id, and clients
  decode it as an integer (the official Mastodon iOS app types it `Int` and
  crashes on a string). Activity.next's notification ids are time-ordered
  UUIDv7 strings (see **Notification ids are time-ordered UUIDv7s** above),
  which can't be numbers, so it emits a deterministic integer derived from the
  group's most-recent notification `createdAt` (epoch ms) — the same
  millisecond that notification's UUIDv7 encodes. This server cannot resolve it
  as a cursor: Phanpy's background poller calls
  `GET /api/v1/notifications?limit=1&since_id=<most_recent_notification_id as
a string>`, which returns an empty page, so that poller never detects new
  notifications (pre-existing behaviour). Some clients also send it back as a
  read marker: Phanpy posts it as the
  `notifications` marker's `last_read_id`, and `POST /api/v1/markers` stores an
  epoch-ms value as the highest UUIDv7 for that millisecond, so it compares
  correctly against real notification ids. Pagination uses the `Link` header and
  the string `page_min_id` / `page_max_id`, which stay real UUID cursors the
  server can resolve. Do **not** "fix" `most_recent_notification_id` back to the
  UUID string: that re-crashes the Mastodon iOS decoder. Unlike Mastodon's
  globally-unique integer notification ids, this timestamp-derived value is not
  guaranteed unique — two groups whose most-recent members were created in the
  same millisecond share it — which is harmless because clients key the list on
  the (unique) `group_key`, not on this field.

### Accounts

- **`agreement` on `POST /api/v1/accounts`.** An API registration must send
  `agreement=true` whether or not the server has terms, as Mastodon requires;
  without it the answer is `422` with an `agreement` `ERR_ACCEPTED` detail.
  The web sign-up form needs it only when the domain it is on has a terms of
  service or privacy policy. Mastodon also stores when a user agreed; this
  server does not. Both paths share Mastodon's `throttle_sign_up_attempts`
  limit, 25 per 5 minutes per trusted client IP, in the `rateLimit` table
  (shared across instances; `429` with `Retry-After`); the credential routes `POST /api/v1/accounts/password`,
  `POST /api/v1/accounts/email`, `POST /api/v1/emails/confirmations` and
  `POST /api/v1/accounts/password/reset[/request]` carry their own per-account
  and per-IP buckets (see "Better-auth" in `docs/architecture.md`).

- **A merged profile's account carries a "Bluesky" field.** While a local
  profile is merged with its hosted Bluesky account, its Account entity gets
  one more `fields` entry, `{ name: "Bluesky", value: "@<handle>" }`, added
  by the server (not in `source.fields`, not editable), so an app user can
  find the other half; the two stay separate accounts in apps (see A merged
  profile per network under [Linked Bluesky accounts](#linked-bluesky-accounts)).
  Only a signed-in caller sees it, and nobody while either half is suspended
  or its account is disabled: it is an opt-in `signedIn` option of the
  Mastodon account reads (off by default), passed by every route that serves
  a verified viewer (accounts, lookup, search, statuses, notifications, follow
  lists and requests, blocks, mutes, endorsements, favourited and reblogged
  by, familiar followers, conversations, list members, suggestions, reports,
  preferences and the credential routes). The public `GET /api/v1/accounts?id[]=`
  batch reads no session, so it never carries the field (as it never lists a
  Bluesky account), and neither do the directory, the instance contact
  account and the admin account entities.

- **`GET /api/v1/tags/:name` always includes `following` and `featuring`.**
  Mastodon omits these optional `Tag` fields for unauthorized tokens;
  Activity.next always returns them, defaulting both to `false` for anonymous or
  unauthenticated requests, so clients get a consistent `Tag` shape. The
  `featuring` flag (Mastodon 4.4.0) also appears on the `POST /api/v1/tags/:name/feature`
  and `POST /api/v1/tags/:name/unfeature` responses.

- **Remote profiles are fetched live instead of served from local history
  only.** Mastodon renders a remote account from whatever has already federated
  to the instance, so a small instance shows an empty profile with zeroed
  counts. Activity.next stores the remote-advertised follower/following/status
  collection totals when it records or refreshes a remote actor. A known remote
  actor is refreshed (stale profile + counter sync) before serialization on
  every account-serving path an authenticated client uses to open a profile:
  `GET /api/v1/accounts/:id`, `GET /api/v1/accounts/lookup`,
  `GET /api/v1/accounts/search` (exact `resolve=true` handle matches), and the
  resolved exact match of `GET /api/v2/search`. The refresh is guarded so hot
  account paths cannot degrade: concurrent requests share one in-flight
  refresh, a failed refresh backs off for a few minutes instead of retrying
  per request, and a slow remote only delays the response briefly — the
  refresh finishes in the background and the stored profile is served in the
  meantime. Relatedly, `GET /api/v1/accounts/lookup` validates a presented
  bearer token up front and rejects an invalid one with `401` (matching the
  rest of the guarded API surface, where stock Mastodon treats lookup as
  fully public); credential-less lookups still serve stored data without any
  remote fetch. The statuses endpoint
  (`GET /api/v1/accounts/:id/statuses`) falls back to fetching the actor's
  recent public posts live from their outbox when the local store cannot fill
  the first page for an authenticated viewer (never for `pinned`, `tagged` or
  `only_fitness`). A live-served page carries no
  `Link` pagination headers (remote ids cannot cursor the local store), and
  the fetched statuses are display-only — they are not persisted. Acting on
  one of them stores it first; see
  [Status Posts & Actions](#agents-status-posts-actions). Inbound remote `Add`
  and `Remove` activities targeting an actor's `featured` collection are not
  ingested yet, so `?pinned=true` reflects local `status_pins` rows only (local
  pins federate outbound via `featured` and `Add`/`Remove`).

### Lists & imports

- **Adding yourself to your own list backfills your recent posts.** As in
  Mastodon (≥ 3.1), a list owner may add their own account to a list without a
  follow, and their posts then fan into it. Mastodon backfills none of the
  owner's history, so only posts written afterwards appear. Activity.next
  backfills the owner's 200 most recent posts other than direct messages
  (`LIST_OWNER_BACKFILL_MAX_POSTS`), so their recent posts appear in the list
  at once. The list's replies policy is applied when the list is read, not
  during the backfill, so replies it hides still count toward the 200 and
  appear if the policy is loosened later.

- **Adding any other member backfills their recent history.** Adding an account
  you follow to a list brings its stored posts into the list, newest first, up
  to `LIST_MEMBER_BACKFILL_MAX_POSTS` (1000) per member and read in pages of
  `LIST_MEMBER_BACKFILL_BATCH_SIZE`, so the work done inside the request (or the
  inbox transaction on a remote Follow Accept) does not scale with how much
  history is cached for the member. An account you have only requested to follow
  can join a list too (Mastodon ≥ 4.2), and its stored posts are brought in the
  same way once it accepts the request. Mastodon ≥ 4.4 merges at most 200 of a
  member's recent posts in both cases, and earlier versions backfill nothing.

- **CSV export and import are plain endpoints.** Exports (`GET
/api/v1/exports/<file>.csv`) match Mastodon's `Export` file formats, and
  `following_accounts.csv` lists the newest follow first. Imports follow
  `Form::Import`, `BulkImportService` and `BulkImportRowService` (merge or
  overwrite, 20,000 rows). Mastodon has no REST API for either, only the
  settings web UI, so `POST /api/v1/imports` and `GET /api/v1/imports[/:id]` are
  this server's own. A file over 5 MiB gets 413 `File is too large`, and the
  body is read with a byte cap, so a chunked body over the limit is refused
  without being buffered. Rows run in resumable, time-budgeted slices of about
  20 seconds rather than one Sidekiq job per row, with one attempt per row. The
  run's lease is renewed after each unit of work, and a NoQueue run is
  unbudgeted and finishes in one go. A row that throws is stored with a generic
  error, not the exception message. A blank or missing follow option leaves an
  existing follow's stored value. A following row, or a list row for another
  account, fails with `Account is blocked` when either side blocks the other or
  the importer blocks the target's domain or its handle's domain, and with
  `Account has moved` when the target has moved. Overwrite matches an account by
  its handle, then by the actor that handle resolves to, so Mastodon's
  local-domain handles still match; a relation is kept, not removed, when a row
  with the same username, whose resolution failed for a reason that may pass,
  names the same domain (a dotted one; the relation's host may be a subdomain of
  it), and that row is retried. Failed rows are kept and listed (up to 100 on
  `GET /api/v1/imports/:id`); Mastodon deletes imported rows and only counts
  failures. A failed NoQueue run finishes the import immediately. When the actor
  starts another import, an unfinished one with no live claim and no progress
  for 15 minutes, or no progress for 24 hours, is abandoned (`lastError`
  "Abandoned: no progress", its lease cleared). A bookmark of a remote status is
  fetched through the existing remote status fetch, which stores only public
  notes, so a non-public remote bookmark fails. A mute's `notifications` flag is
  Mastodon's `hide_notifications`.

### Admin

- **Admin account ids are the actor id space, not numeric snowflakes.**
  `Admin::Account.id` (and the `account`/`target_account`/`assigned_account`/
  `action_taken_by_account` ids embedded in `Admin::Report`) is exactly the id
  the public `Account` entity emits for that actor — its UUIDv7 `publicId`, or
  the legacy colon-encoded actor id for an actor that has none — never the
  internal login-account UUID. The two id spaces move together by construction,
  so an admin account id is always usable against the ordinary account
  endpoints. Admin report ids are the raw report UUIDs. Admin tooling that
  assumes numeric ids must treat these as opaque strings. Because one login
  account can own several actors across domains,
  `suspend`/`silence`/`sensitize` act per actor and apply
  to remote actors too, while `disable`/`enable`/`approve`/`reject` are
  local-account-only (a remote target returns `422`); a full Mastodon-style
  "suspend freezes login" needs both `suspend` and `disable`, or `suspend` on
  every actor the account owns — sign-in is refused when every actor is
  suspended, because the session would be minted only for every guarded route
  to refuse it. An account
  that signed up on a domain that sells a plan is `pending` until its first
  payment approves it, so `approve` answers 422 for it (`reject` works); no
  other account is ever pending.

- **Admin endpoints accept only admin scopes from a bearer token.** A bearer
  token calling any `/api/v1/admin/*` or `/api/v2/admin/*` route
  (`AdminApiGuard`) needs `admin:read` for `GET` and `admin:write` for
  mutations, or the route's own granular scope where it opts into one
  (`admin:read:accounts`, `admin:write:reports`, …). A token holding only the
  coarse `read`/`write` scopes is refused as `insufficient_scope`, matching
  Mastodon, where `read` never implies `admin:read`; an admin client must
  request the admin scopes explicitly. The refusal is a `401`
  (`insufficient_scope`, this repo's bearer-failure convention), where Mastodon
  answers `403`. The account's admin role is checked as well (`403`
  without it) — both must hold. A cookie-session admin (the web
  admin UI) carries no scopes: it is gated by the admin role, the account and
  actor state checks (disabled, unconfirmed, moderation-blocked) and, for
  mutations, the same-origin proof; scopes do not apply.

### Instance & health

- **`GET /health` returns JSON, not `text/plain`.** Mastodon's health endpoint
  renders `text/plain` body `OK`; Activity.next returns `{"status":"UP"}` with a
  `200 OK`. Liveness probes should assert on the `200` status, not the body.

- **`GET /api/v1/instance/privacy_policy` returns 404 when unset.** Mastodon
  falls back to a bundled default privacy policy when the admin has not set one.
  Activity.next ships no default, so the endpoint returns `404` until a policy
  is saved in Admin › Server settings or `ACTIVITIES_PRIVACY_POLICY` is set (clients
  hide the link on a 404), and `/api/v2/instance` reports
  `configuration.urls.privacy_policy` as `null` then, where Mastodon always has
  a URL. The companion `GET /api/v1/instance/terms_of_service` (and `/:date`)
  404-when-unset and its `null` `configuration.urls.terms_of_service` already
  match Mastodon. Both documents are Markdown rendered like Mastodon's
  serializers (Redcarpet with `escape_html` and `no_images`, `%{domain}`
  replaced); bare URLs and email addresses are also linked. Only the current
  version of each is kept: the terms report the UTC date they last changed as
  their single `effective_date` and are never `succeeded_by` another, and the
  policy's `updated_at` is when it last changed. A document pinned by the
  environment has no date and reports the epoch (`1970-01-01`).

## Not planned

These endpoints are not implemented and are not currently on the roadmap. They
can be revisited on demand — file an issue if you need one.

- Admin IP blocks — `/api/v1/admin/ip_blocks`
- Admin email domain blocks — `/api/v1/admin/email_domain_blocks`
- Admin canonical email blocks — `/api/v1/admin/canonical_email_blocks`
- Admin measures / dimensions / retention — `/api/v1/admin/measures`,
  `/api/v1/admin/dimensions`, `/api/v1/admin/retention`
- Admin trends moderation — `/api/v1/admin/trends/*`
- Annual reports ("wrapped") — `/api/v1/annual_reports/*`
- Link timeline — `/api/v1/timelines/link` (preview cards are stored now, but
  this timeline also needs the trend ranking that `/api/v1/trends/links` does
  not compute)
- Async refreshes — `/api/v1_alpha/async_refreshes`
- The out-of-band redirect flow — `urn:ietf:wg:oauth:2.0:oob`
- Collections — `/api/v1/collections/*`, `/api/v1/accounts/:id/collections`,
  `/api/v1/accounts/:id/in_collections` and `/api/v1/timelines/collection/:id`
  were removed and answer 404; the `read:collections` and `write:collections`
  scopes are still accepted at sign-in. Saved posts are organised with private
  [bookmark folders](#bookmark-folders) instead, which never federate.
- Streaming API — `/api/v1/streaming` is not implemented and not planned;
  `configuration.urls.streaming` stays empty, so clients poll. A WebSocket
  upgrade to it gets a `404` at once (`instrumentation.ts` installs
  `lib/services/mastodon/streamingUpgrade.ts`): Next.js leaves an upgrade it
  has no route for open, so it would hang until the host's request timeout.

## Extensions

Activity.next adds endpoints and parameters beyond the Mastodon surface. These
are not part of the Mastodon API and are safe for Mastodon clients to ignore.

### Statuses & posting

- **Web thread context** — `GET /api/v1/statuses/:id/thread?ancestors_limit=&descendants_limit=`
  is the web client's own route (`getStatusThread` in `lib/client/statuses.ts`),
  behind "Load earlier posts" and "Load more replies" on the post page and the
  fitness activity page. It runs `getStatusContext` for the viewer
  (`OptionalOAuthGuard`, so a session or a token; signed out it is public
  statuses only) with the two limits, clamped into `[1, 400]` ancestors and
  `[1, 500]` descendants (`clampedLimit`; missing or malformed values take the
  page's first step, 40 and 60, from `threadPageLimits.ts`), and signed out
  into `[1, 120]` and `[1, 200]`, the middle step, where the page's pager
  stops for a signed-out reader too. It answers
  `{ ancestors, descendants, hasMoreAncestors, hasMoreDescendants }` with the
  same domain statuses the page renders, serialized the same way (`cleanJson`,
  dates as epoch milliseconds), not Mastodon `Status` entities. An unknown
  status, or one the viewer may not read, is `404` `{ error }`. A signed-in
  read whose ancestor walk stops at a parent this instance does not have
  queues that parent's fetch, as the context route does
  (`queueThreadGapBackfill`). Requests are
  limited to 30 a minute per signed-in actor and per trusted client address
  (`getTrustedClientIp`), and signed-out requests to 300 a minute in all
  (`429` `{ error }`); together with the capped limits and the loader's visit
  budget this keeps an anonymous reader's work bounded. Without trusted proxy
  client-address headers (`ACTIVITIES_TRUST_PROXY_IP_HEADERS`) there is no
  per-address window, so every signed-out reader shares the one 300-a-minute
  pool; that is why signed-out requests stop at the middle step. No CORS preflight: it
  is not a Mastodon endpoint, and `GET /api/v1/statuses/:id/context` is
  unchanged.

- **Declared language of a new status** — `POST /api/v1/statuses` (notes and
  polls, immediate and scheduled at publish time) stores `language` by the same
  chain as Mastodon: the request's own `language` as sent (trimmed, never cut to
  two letters, so `yue`, `fil` and `zh-TW` survive; a malformed value such as
  `English` is ignored), else the author's saved
  posting language (`defaultLanguage`, Mastodon's `source.language`; ignored
  when it is not a 2-3 letter code with optional subtags), else `en`. That last
  step is `getPostingLanguage` (`lib/utils/postingLanguage.ts`), the same value
  `verify_credentials` reports as `source.language` and Settings → Posting & reading
  shows, so a created status always has a language
  (`GET /api/v1/preferences` still reports `posting:default:language` as null
  when none is set or it is malformed, as Mastodon does). Only the request's
  own language is passed to content-based detection as its hint, on create and
  on edit; a defaulted or stored one is not.

- **Audience of a new status** — `POST /api/v1/statuses` (notes and polls,
  immediate and scheduled) takes `visibility` as sent. Omitted, a top-level post
  takes the author's Settings "Posting privacy" (`defaultPrivacy`, Mastodon's
  `default_privacy`, `source.privacy` and `posting:default:visibility`), as
  Mastodon does, and a reply takes the visibility of the post it answers, where
  Mastodon gives it the author's default too (`PostStatusService`). The route
  resolves it once (`resolveVisibility`), and the plan limits, the content checks, a held post,
  a scheduled post's params and the created status all use that value; the
  Idempotency-Key hash keeps the request as sent, so a retry is answered with
  the first post after the setting changed. A reply to a Bluesky post is public.
  A quote of one goes to Bluesky, which has public posts alone, so a
  followers-only or direct setting is refused with `422`, as asking for that
  `visibility` is, and never made public; `public` and `unlisted` post it. An
  omitted `quote_approval_policy` takes the author's "Who can quote"
  (`defaultQuotePolicy`), for a note and a poll alike; a held post keeps the
  policy it was sent with, and a scheduled one, whose params have no such field,
  takes the setting when it is published. An edit never changes the policy.
  Unlike Mastodon, the setting may be `direct`; a direct post that mentions nobody (and does not reply to a direct one) is refused with
  `422` (`DIRECT_POST_WITHOUT_MENTION_ERROR`).

- **Sensitive flag of a new status** — `POST /api/v1/statuses` (notes, polls,
  scheduled posts and replies to Bluesky posts) stores `sensitive` as sent, and
  an omitted `sensitive` takes the author's "Mark media as sensitive by default"
  (`defaultSensitive`, Mastodon's `default_sensitive` and
  `posting:default:sensitive`), as Mastodon does; a scheduled post takes the
  setting as it is when the post is scheduled, not when it is published. The
  Idempotency-Key hash reads
  an omitted value as `false`. The flag is returned as the Status `sensitive`,
  changed by `PUT /api/v1/statuses/:id`, and federated as the Note's or
  Question's `sensitive`, and a post's media is covered by it under Settings ›
  Preferences › Media display. The web composer sets it, and the declared
  `language`, from its Post options menu.

- **Atomic `Idempotency-Key` on `POST /api/v1/statuses`** — `Idempotency-Key`
  (up to 255 characters; a longer key is rejected with `422` before any work)
  is claimed atomically inside the same database transaction as the status row
  creation (`createNoteWithResult` / `createPollWithResult` in
  `lib/database/domains/status/writes.ts`), scoped to `(actorId, key)`, stamped
  with the time of the request (not a backdated `created_at`), and bound to a
  SHA-256 `contentHash` of the normalized request payload (`status`,
  `spoiler_text`, `visibility`, `sensitive`, `language`, `in_reply_to_id`,
  `quoted_status_id`, `quote_approval_policy`, `media_ids`, `poll`,
  `fitness_file_id`, `scheduled_at`, `created_at`). A repeat with the same key
  and identical payload returns `200 OK` with the existing serialized `Status`
  without creating a second status or enqueuing a second federation delivery;
  a repeat with the same key and different request parameters returns
  `422 Unprocessable Entity` (`{ error }`). An immediate (unscheduled) request
  is checked against its key right after the body parses, before the
  poll/media, content-limit and `created_at` checks: the hash binds the payload
  the kept post was accepted with, so a retry is answered with that post even
  after an admin lowered a limit. A scheduled request does not look its key
  up; it claims it when it publishes (below). A key stored before content hashing
  (a `NULL` hash) matches any payload. Concurrent requests for the same
  `(actorId, key)` in one process wait for the first request's create; across
  processes the `(actorId, key)` unique constraint inside the status creation
  transaction picks one winner, and the others answer as a repeat does. Each
  key records how far its create got (`idempotency_keys.state`): `pending`
  from the claim, `publishing` while a request is queueing its federation job
  (stamped with `stateChangedAt`), `publish_failed` when the post was saved but
  that job could not be queued, and `complete` once the queue has accepted it
  (keys stored before the column existed are `complete`). After the status row commits, the steps that
  complete the post (mention, hashtag and emoji tags, attachments, timelines,
  fitness linking and the hydrating re-read) must all succeed. When one fails,
  its parallel siblings are allowed to settle, then the not-yet-federated
  status is deleted locally (no `Delete` is sent) together with this request's
  key (`discardUnpublishedStatus`), and the route answers `400`, so a retry
  with the same key creates the post afresh. The discard happens only while the
  key is still `pending`: if a retry has taken the key over and sent the post
  (see below), the post is kept as it was left. A post that stays (that case,
  or a discard that itself fails) answers `503` as below, never `400`, and so
  does any failure after the post was saved or found by a repeat (such as
  serializing it for the response): a `400` tells a client nothing was kept,
  and an edited resend under a new key would post it twice. Queueing
  `SendNoteJob` / `ProcessFitnessFileJob` is the commit point, on every queue:
  a queue error is ambiguous (the job may have been accepted, or run inline),
  so the post is kept, the key moves to `publish_failed`, and the route answers
  `503 Service Unavailable` (`{ error }`). A retry with the same
  key queues the job again under the same deterministic job id and answers
  `200 OK` (or `503` again); without a key nothing re-sends that post. Of the
  create and its retries, one queues the job at a time: each takes the key to
  `publishing` with one conditional update first; the queue's acceptance then
  moves it to `complete` and a queue error to `publish_failed`. When that
  state write fails the key stays `publishing`, and a retry answers `409`
  until it is 60 seconds old, then queues the job again under the same id. Best-effort steps (detected language, hashtag
  counters and search indexing before the publish; the quote request,
  notifications and alerts, and link preview sync after it, which run even
  when the publish failed, since the post is kept) are logged on failure and do
  not change the response. A repeat that finds the key `pending` waits for the create when it
  runs in the same process. Otherwise it answers `409 Conflict` (`{ error }`,
  retryable) while the key is younger than 60 seconds
  (`IDEMPOTENCY_PENDING_STALE_MS`), and after that treats the key as
  `publish_failed`, since its process most likely stopped: that post is sent
  as it was left, which can be incomplete if the process died part-way through
  the completion steps. Such a retry only queues the federation job: the quote
  request, notifications and alerts, and link preview sync of a create whose
  process stopped before running them are never run (re-running them could
  notify twice), and its hashtags are uncounted if it stopped before counting
  them. A process that stops after taking the key to `publishing` leaves it
  there, and a retry 60 seconds later queues the job again under the same id;
  if the queue had in fact accepted it, or the publish ran longer than 60
  seconds (on the inline NoQueue, a slow inline fan-out), the job is queued
  twice, which only QStash and the database queue deduplicate. A repeat that
  finds the key but not its status re-reads the key, and answers `410` only
  when the key still names that status; when the create was discarded in
  between, the repeat creates the post afresh. Deleting a status
  (`lib/database/domains/status/deletion.ts`) preserves its `idempotency_keys`
  row as a tombstone, and retrying with the key of a deleted status returns
  `410 Gone` (`{ error: 'The status associated with this Idempotency-Key was deleted' }`)
  instead of recreating the post. A scheduled status claims its key (the
  client's, or `scheduled-<id>`) the same way when it publishes, bound to a hash
  of its stored params; when that key already belongs to a deleted status or to
  different content, the scheduled status is dropped with a warning. A publish
  that would answer `503` or `409` fails the job instead and keeps the scheduled
  row, so the queue's retry finishes the post through the same key. Keys older
  than 7 days (`IDEMPOTENCY_KEY_TTL_MS`) are purged by
  `deleteExpiredIdempotencyKeys` on each pass of the maintenance sweep
  (`runActorDeletionSweepSteps` in `lib/services/actors/actorDeletion.ts`), and
  erasing an actor deletes all of its keys.

- **Backdated statuses** — `POST /api/v1/statuses` accepts an optional
  `created_at` (JSON or form field): an ISO 8601 date-time with `Z` or an
  offset, for example to post a photo album dated at the end of the event it
  records. The status, its poll and its attachments are stored with that time,
  the status's UUIDv7 `id` is minted from it (so id order still matches
  `created_at` order on every timeline), and the federated `Create`/`Note`
  carries it as `published`. A blank value means now. It is answered with a
  422 `{ error }` when it is not a date-time with a zone, is at or before 1970-01-01T00:00:00Z,
  is more than one minute in the future, or is combined with `scheduled_at`. A
  poll's `expires_in` still counts from the time of the request. A backdated
  status lands at its backdated position on timelines, not at the top as a new
  post, so clients polling with `since_id`/`min_id` will not pick it up, and a
  backdated direct message older than a conversation's latest message does not
  mark the conversation unread or move it up the conversations list (its mention
  notification still arrives). Mastodon clients never send it.
- **Scheduling needs a queue that runs delayed jobs.** A scheduled status is
  published by a delayed job, and the inline NoQueue (tests, and Vercel with no
  queue configured) drops delayed messages (`Queue.dropsDelayedJobs`), so under
  NoQueue `POST /api/v1/statuses`
  with a non-blank `scheduled_at` and `PUT /api/v1/scheduled_statuses/:id`
  answer 422 `{ "error": "Validation failed: Scheduled at is not available on
this server" }` instead of storing a post that would never be published. The
  database queue (the default), QStash and Cloud Tasks schedule normally.

- **`?format=activities_next`** — timeline endpoints,
  `GET /api/v1/trends/statuses`, `GET /api/v1/accounts/:id/statuses` and
  `GET /api/v1/statuses/:id` accept
  this query flag to return the web client's own status shape — the internal
  Status serialized for the web, sanitized HTML included — instead of the
  Mastodon status shape (the web `/explore` Posts tab uses it to render the
  interactive timeline post component). The single-status endpoint answers
  `{ status }` after the same read checks as its Mastodon shape (404 when
  missing or unreadable), so a feed can replace one card's body in place;
  unlike the Mastodon shape it carries no `filtered` annotation. An unknown or
  absent format keeps the Mastodon entity. On the
  account statuses endpoint the body is
  `{ statuses, nextMaxStatusId, repliesTabStatusIds, context }` with no `Link`
  header: a local account's profile page loads its older posts with it,
  passing `nextMaxStatusId` back as `max_id` the way Mastodon's web profile
  pages this endpoint. `repliesTabStatusIds` lists the page's statuses that
  open the local profile's Replies tab, always empty for a remote account (see [Profile tabs](architecture.md#profile-tabs-and-the-edit-profile-page)).
  `context` is the same reply parent previews the home timeline's payload
  carries, holding only parents the requesting viewer may read (signed out:
  publicly readable ones); a remote account's body has no `context`. The
  Mastodon response is unchanged. With `only_fitness=true` it is the feed of
  the profile's Fitness tab. `GET /api/v1/timelines/list/:id` returns
  `{ statuses, context, nextMaxStatusId, prevMinStatusId }`, the same `context`
  of reply parent previews the home timeline's payload carries.

- **`?only_fitness=true` on `GET /api/v1/accounts/:id/statuses`** — returns only
  the account's statuses with a processed fitness activity (a stored activity
  file that finished processing), in either format. It narrows the page in the
  query, like `only_media`, so `limit` and the cursors count activities only,
  and it goes through the same audience and read checks as the unfiltered list.
  It combines with the other filters and is kept in the `Link` header. Activity
  files belong to this server's own posts, so with it the endpoint never reads
  a remote account's posts live. Values are `true`, `1`, `false` and `0`.

### Bookmark folders

Private, owner-only folders for bookmarks. A bookmark is in at most one folder
(`bookmarks.folderId`, null for unfiled); folders live in `bookmark_folders`
and are never federated, never in ActivityPub output and never on a public or
profile route. Every route uses the bookmark scopes: `read` or
`read:bookmarks` to read, `write` or `write:bookmarks` to change. Another
actor's folder id answers `404`, like a missing one. Errors are `{ error }`.

- `GET /api/v1/bookmark_folders` — the viewer's folders as
  `[{ id, name, created_at, updated_at }]`, ordered by name
  case-insensitively. There are no counts: a folder can hold bookmarks of
  statuses the viewer can no longer read, which the bookmark list skips.
- `POST /api/v1/bookmark_folders` with `{ name }` creates one, and
  `PATCH /api/v1/bookmark_folders/:id` with `{ name }` renames it. The name is
  trimmed and must be 1–120 characters and unique per actor ignoring case
  (checked in the domain layer, so SQLite and PostgreSQL agree); an actor has
  at most 200 folders. A bad name, a duplicate or a 201st folder is `422`.
- `DELETE /api/v1/bookmark_folders/:id` deletes the folder and unfiles its
  bookmarks in the same transaction; they stay bookmarked.
- `PUT /api/v1/statuses/:id/bookmark_folder` with JSON `{ "folder_id": string |
null }` files the status into one of the viewer's folders, or unfiles it with
  `null`. A status that is not bookmarked yet is bookmarked first, so one call
  both bookmarks and files. It answers the `Status`. Unbookmarking
  (`POST /api/v1/statuses/:id/unbookmark`) removes the bookmark and its folder
  with it; bookmarking again starts unfiled, and a plain
  `POST /api/v1/statuses/:id/bookmark` never changes the folder.
- `GET /api/v1/bookmarks` is unchanged for Mastodon clients and takes an
  optional `folder_id`: a folder id, or `none` for the unfiled bookmarks. The
  filter is applied in the keyset query, and the `Link` header carries
  `folder_id` into the next and previous pages. The cursors are opaque
  base64url tokens carrying the bookmark's `(createdAt, id)` keyset, not bare
  `bookmarks.id` values: `createdAt` does not follow id order (imports set it),
  and a cursor that carries its own keyset needs no row to look up, so
  unbookmarking the post a cursor names no longer ends the list. A bare numeric
  id — the cursor older `Link` headers and clients still send — is still
  accepted and resolved against the row it names; one whose row is gone returns
  an empty page, as before.
- The `Status` entity has a top-level `bookmark_folder_id` (beside `reactions`
  and `fitness`): the id of the viewer's own folder holding the status, and
  `null` when the viewer has not bookmarked it, left it unfiled, or is signed
  out. Status hydration reads it with the viewer's bookmark state
  (`buildViewerHydration`), so it is only ever the requesting viewer's folder.

### Media & uploads

- **`Activities-Expected-Actor` on `POST /api/v1/statuses` and the upload
  routes** — a web-client extension (not part of Mastodon, and not listed in
  `Access-Control-Allow-Headers`): the offline send queue sends the id of the
  profile a post was written as, so a resend under another profile's cookie
  cannot create the post as that profile. The queue's uploads carry it too, so
  one profile's photos and activity files (with their GPS) never become another
  profile's media or fitness rows: `POST /api/v1/media` and `POST
/api/v2/media`, `POST` and `PATCH /api/v1/medias/presigned` (the presigned
  upload and its completion), `PUT`/`PATCH /api/v1/media/:id` (a video's
  thumbnail) and `POST /api/v1/fitness-files`. The Messages page sends it
  too, on its posts and on every `/api/v1/conversations` route, reads
  included, so one profile's conversations never load into another's page.
  When the header names an actor other than the authenticated one, each of these answers `409`
  (`{ error: 'Signed in as a different profile' }`) and writes nothing: the
  check runs right after authentication, before the body is read and before
  any row or stored file. On `POST /api/v1/statuses` that is also before the
  `Idempotency-Key` length check and any replay, so a mismatch is never answered
  with a replay of the key the current actor already claimed. An absent or
  whitespace-only header is ignored, so Mastodon clients and the composer are
  unaffected. `GET /api/v1/notifications/unread_count` checks it the same way
  for the web menu, which must not show one profile another's count. The literals live in `lib/services/statuses/expectedActor.ts`
  (dependency-free, shared with the web client) and the check in
  `expectedActorMismatchResponse` (`expectedActorMismatch.ts` beside it).

- **Presigned / direct-to-storage media** — `/api/v1/medias/presigned` (and the
  Strava archive presigned upload) provide an asynchronous upload path that
  offloads bytes directly to object storage.

### Gallery

- **Media details and gallery** — `GET`/`PUT`/`PATCH /api/v1/media/:id` carry a
  non-Mastodon `details` object (snake_case on the way in), and
  `/api/v1/gallery/*` and `/api/v1/accounts/:id/gallery/*` serve the gallery.
  `GET /api/v1/accounts/:id/gallery/media` takes `q` from anyone (words every
  photo must match, folded like search, in its alt text, species, scientific
  name, group or taxon path, and for the owner only its place name; anyone else
  searches the alt text of the posts they may read), and owner-only query parameters: `show`
  (`all`, `in_gallery`, `hidden`, `not_posted`, `not_in_album`; ignored for anyone else),
  `sort` (`taken_desc` default for UI, `uploaded` default for API and non-owners, `taken_asc`),
  `cursor` (opaque keyset date cursor `<sortAt ms>:<mediaId>` for date sorts),
  `taken_from` and `taken_to` (`YYYY-MM-DD` inclusive UTC date range),
  `place` (place name or `none`), `activity_id` (fitness file id or `none`; the activity's route map image, found by its `attachments.isRouteMap` flag and so still after a post edit renames it or the photo editor moves its file, is not one of its photos), and `album_id`
  (calculates membership for album pickers), `include_total=true`, `include_days=true` (the
  owner's page then also carries `days`, per-day stats keyed by the day a photo is shown under:
  `YYYY-MM-DD` of `sortAt` for a dated photo under a date sort, `uploaded:YYYY-MM-DD` of
  `createdAt` for a dateless photo under a date sort and for every photo under `sort=uploaded`),
  and `day_key` (restricts a normal list page to one matching day, or is required with
  `ids_only`). Anyone else's copies of these owner-only
  parameters are ignored, even malformed ones (only `gear_id` and `ids_only` answer 422 to a
  non-owner); `max_id` still pages the `uploaded` order. `ids_only=true&day_key=<GalleryDayKey>`
  is an owner-only read answered as `{ mediaIds }` — the ids of that day's matches from
  `offset` (an integer from 0 to 100,000, default 0), `limit` at most (capped at the album item cap, not the page's 60), in `sort` order, minus the `album_id`
  album's members (`album_id` excludes here rather than counting) — and it answers 422
  `{ error: 'ids_only is only available to the owner' }` to anyone else, checked before the
  owner-only strip so it is never silently honoured, like `gear_id`; the owner's 422s include an
  invalid `day_key` on either read, `ids_only` without `day_key`, a `day_key` that does not match
  `sort`, and `ids_only` with `cursor` or `max_id`. On a normal read, `day_key` filters the list
  page to that day and keeps normal cursor or `max_id` pagination. The response adds
  `nextCursor` for date pagination (while `nextMaxId` is used for `uploaded`), `total` (matching
  photos across all pages, on the owner's first page when `include_total=true`), `inAlbumTotal`
  (when `album_id` is supplied), `days` (when `include_days=true`), and reports `inGallery`,
  `posted`, `uploadedAt` and `albumCount` on each of the owner's items. Photos with no `sortAt` (inserted by a build older than the migration) are left
  out of the date sorts (see [Repairs that stay with v1.250.44](maintenance.md#repairs-that-stay-with-v125044)).
  `place=none` and `activity_id=none` are reserved values meaning "no place" and "not from an
  activity" (any media on an activity's post counts as from it, the route map included); a place literally named "none" cannot be selected by name (accepted limitation).
  `GET /api/v1/gallery/media/facets?show=<GalleryShow>` is an owner-only endpoint returning filter facet options
  and counts across the owner's media in `show`: `total`, `species`, `places`, `noPlaceCount`, `months`
  (`YYYY-MM` UTC), `activities`, and `notFromActivityCount`. Photos the
  owner added in Gallery without a post (`POST /api/v1/gallery/media` with
  `{ "media_ids": [...] }`, up to 40, scope `write` or `write:media`, answers
  `{ "media_ids": [...] }` with the ones kept) are listed to the owner only,
  with a `null` `statusId`; they are never shown to anyone else and never
  federated, and `DELETE /api/v1/media/:id` removes one (Mastodon's media
  destroy, which still refuses media a post uses).
  `PUT /api/v1/statuses/:id` accepts `media_attributes[][description]` of up to
  1500 characters, as `PUT /api/v1/media/:id` does and as Mastodon does, and an
  edit that sends only `media_attributes` keeps the post's
  text, spoiler, sensitivity, visibility and other attachments (with the alt
  text they already publish: only the photos it describes change theirs),
  records a history entry and federates one Update.
  The owner's `details` (camelCase on the way out) also reports what the
  lookups found: `subject.taxonKey`, `subject.taxonRank` (the GBIF rank,
  upper case, such as `SPECIES` or `GENUS`; null unless the lookup resolved and confirmed a taxon),
  `subject.taxonPath`,
  `subject.iucnCategory`, `subject.threatStatus` (`threatened`,
  `not-threatened` or `unchecked`), `subject.lookupStatus`,
  `subject.lookupAt` (when the status was last written, ISO 8601),
  `subject.lookupStale` (pending for over two minutes, so Retry is offered),
  `place.countryCode`, `place.nameSource`, `place.lookupStatus`,
  `place.lookupAt`, `place.lookupStale` (the same rules for the place
  lookup), and the
  model's `subjectSuggestions`. None of the IUCN fields or the suggestions is
  ever returned to anyone else, and a threatened or not-yet-checked species'
  `place` is `null` for every non-owner. `POST /api/v1/media/:id/subject-suggestions`
  and `POST /api/v1/media/:id/lookups` are owner-only; Mastodon clients get no
  suggestions. A suggestions body that is JSON but not `{ refresh?: boolean }`
  is a 422. A lookups body may be `{ kind?: 'subject' | 'place' }`: a kind
  retries only that lookup (the web dialog sends the kind of the Retry that
  was pressed, so a subject Retry never re-queues the place), and an empty
  body, or none, retries both; any other JSON body is a 422 that costs no
  retry. Fresh suggestion runs are limited to 30 per actor per hour, lookup
  retries to 20 per actor per hour, and `GET /api/v1/gallery/taxa` (species
  search for the picker) to 60 per actor per minute, all answering 429 past the
  limit; the counters are in process
  (`createWindowCounter`, `lib/services/gallery/lookups/rateLimit.ts`). See "Media Details, EXIF and Gallery Settings" in
  [maintenance.md](maintenance.md#media-details-exif-and-gallery-settings).

- **Photo edits** — owner-only, non-Mastodon routes under
  `/api/v1/media/:id/edit` (`write` or `write:media`, or the web session):
  `GET` answers `{ media, edit, usage, capabilities }`, `GET …/edit/source`
  streams the uploaded original from this origin, `POST` (multipart: `file`,
  `recipe`, `base_version`, `save_id`, `apply_to_posts`, `focus`, plus a
  `mask_<id>` PNG per new or changed subject or brush mask) stores the
  browser's render as the live file, `GET …/edit/masks/:maskId` streams one
  stored mask PNG (owner-only, `Cache-Control: private`; never federated nor
  in any public entity), and
  `POST …/edit/revert` (JSON) restores
  the original and removes the masks. `GET` lists the stored masks as
  `edit.masks: [{ id, url }]` and offers the browser's subject model as
  `capabilities.subjectModel` (`null` when the server turned it off). Photo editing uses client-side Look Presets rather than a remote enhance endpoint. Errors are `{ error }`; a stale `base_version` is
  `409 { error: 'stale', edit: { version, saveId } }`. The owner's `details`
  gains `edit: { version, editedAt }` and the public media details gain
  `editedAt` (ISO 8601, null when unedited). The Mastodon `MediaAttachment`
  is unchanged: its `url` and `meta` already describe the live file, so a
  Mastodon client sees an edited photo as an ordinary one (`preview_url` is
  the edited file too, even when a client had uploaded a thumbnail for it). See "Media Details,
  EXIF and Gallery Settings" in
  [maintenance.md](maintenance.md#media-details-exif-and-gallery-settings).

- **Gallery albums** — owner-only, non-Mastodon routes (snake_case on the way
  in), taking `read` or `read:statuses` to read and `write` or `write:media` to
  write (or the web session). `GET /api/v1/gallery/albums` returns `albums`
  (each with `itemCount`, dates, `cover`, `previews` and the owner-only
  `hiddenPlaceCount`) and a top-level `photoCount`, the number of distinct
  photos across them; `POST` creates one (`title`, `description`,
  `visibility` `public` or `private`, `sort_order` `taken_desc`, `taken_asc` or
  `added_desc`, optional `cover_media_id` which must be one of `media_ids`, and up to 100 `media_ids`, created together with the album in one transaction). `GET`, `PATCH` (`cover_media_id` must
  be an item, `null` clears it) and `DELETE /api/v1/gallery/albums/:id` read,
  change and remove an album, the `GET` carrying the facts (the public-safe
  numbers, for a private album too), species chips, `mediaIds` (every photo
  the owner can see in it), `storedItemCount` (the items that count against the
  2,000 cap, including photos whose post was deleted, which `itemCount` leaves
  out) and the first page of photos (`?limit&sort`). Each
  album card carries the owner-only `hiddenPlaceCount`. `GET`, `POST` and `DELETE
/api/v1/gallery/albums/:id/items` page the photos (`?max_id&limit&sort&subject`)
  and add or remove `media_ids` (1 to 100; the `POST` answers `added`,
  `existing` and `skipped`, and is all or nothing). An album holds at most 2,000
  photos and an actor 200 albums (422 past either). A missing album and
  somebody else's both answer 404; writes are limited to 120 per actor per
  minute (429, in process). Albums are not federated.

- **Public gallery albums** — `GET /api/v1/accounts/:id/gallery/albums` and
  `GET /api/v1/accounts/:id/gallery/albums/:albumId`, non-Mastodon, CORS `GET`s
  behind `OptionalOAuthGuard` (`read` or `read:statuses`, or no token, or the web
  session), answering for whoever is asking. The list returns `albums` (each
  with `itemCount`, `firstAt`, `lastAt`, `cover` and `previews`) and `photoCount`
  for the albums that viewer can open: for anyone but the owner, only `public`
  albums with at least one photo they can see, every number computed from the
  photos they can see, in last-updated order. For anyone but the owner an album's
  `createdAt` and `updatedAt` are not the stored times (which move whenever the
  owner adds or removes any photo, visible or not) but when the first and the
  latest photo that viewer can see joined the album, and the list order uses the
  latter. The album returns `album`, `facts`, `species` and a page
  of `items` with `nextMaxId` (`?max_id&limit&sort&subject`; `limit` 1 to 60,
  default 24, clamped; a bad `max_id`, `sort` or `subject` is a 422). A private
  album, a missing one, another account's, and one with no photo the viewer can
  see are all the same 404, answered before the query is checked, and so is a
  missing or remote account. `place` on an item is exactly `getPublicPlace`;
  `coverMediaId` is null and `hiddenPlaceCount` 0 for everyone but the owner,
  and no IUCN or lookup field is ever sent. Reads are limited to 300 per viewer
  per minute (429, in process): a signed-in viewer by actor, a logged-out one
  by client address only when `ACTIVITIES_TRUST_PROXY_IP_HEADERS` is on, and
  otherwise not limited here.

- **`GET /api/v1/media/:id/albums`** — owner-only, non-Mastodon, for the add to
  album menu (taking `read` or `read:statuses`, or the web session). It answers
  `albums` (every album of the caller, last updated first, each with `id`,
  `title`, `visibility` and the `itemCount` the owner sees), `albumIds` (the
  ones that hold this photo) and `addable` (the owner's posted or Gallery-added
  media, whatever its gallery switch, or a pending upload; a photo that cannot
  be added can still be taken out). Media that does not exist and media that is
  somebody else's both answer 404. Adding and removing use the album `items` routes above.

- **`POST /api/v1/gallery/albums/membership`** — owner-only, non-Mastodon, taking
  `read` or `read:statuses` (or the web session). Body: `{ media_ids: [...] }`
  (1–100 `media_ids`, 422 otherwise); answers `albums: [{ id, mediaIds }]` for
  the caller's albums only that hold at least one of the ids. Not rate limited.

- **Gallery album suggestions** — owner-only, non-Mastodon, computed on demand and
  never stored; they take `read` or `read:statuses` (or the web session).
  `GET /api/v1/gallery/albums/suggestions?time_zone=` (an IANA zone name; the day of an
  activity is read in it, default `UTC`; 422 otherwise. A photo's day is its UTC
  date, as an album shows it, and a photo day matches an activity on that date, or, when
  none is on it, on the zone's date of any of its photos) returns `suggestions`, most
  recent first, each with `id`, `kind` (`trip`, `species` or `activity_day`),
  `title`, `photoCount`, `firstAt`, `lastAt`, `preview`, `mediaIds` (at most
  2,000, newest first) and `truncated`, `placeCount`, `speciesCount` and
  `activityCount`. A title speaks only for the photos a visitor could see and names a
  place only when all of them show that one place, so a hidden location, a
  threatened species or a trip through several places never appears in it; with
  no such photo it is a generic "Trip", "Species series" or "Day out", and
  "Activity day" appears only when one of the day's activities is on a post a
  visitor can read. A suggestion an existing album already holds in full (the
  `mediaIds` it offers) is left out.
  `GET /api/v1/gallery/albums/suggestions/media?media_ids=1,2,3` (1 to 100 ids)
  returns `items`, the owner's gallery photos in the order asked, leaving out
  any that are not. Reads are limited to 20 (suggestions) and 120 (photos) per
  actor per minute (429, in process).

### Fitness

- **Fitness tracking** — `/api/v1/fitness/*` (general settings, `.fit`/`.gpx`/`.tcx`
  imports, Strava sync) plus per-account fitness summaries, calendars, activity
  types, and route heatmaps under `/api/v1/accounts/:id/fitness-*`.
  `POST /api/v1/statuses` also accepts an optional `fitness_file_id` (JSON or
  form field) for note statuses, linking an uploaded fitness file owned by the
  caller to the newly created status and queuing `ProcessFitnessFileJob` (it
  answers `422` when combined with `poll`, when the file does not exist or
  belongs to another actor, or when the file is already attached to a status),
  and the serialized Mastodon `Status` entity includes an optional `fitness`
  object (`StatusFitnessFile`) when a fitness file is attached. The web composer
  (`createNote` and `createPoll` in `lib/client/statuses.ts`) posts through
  `POST /api/v1/statuses` using these extensions alongside `quoted_status_id`,
  `quote_approval_policy`, and `Idempotency-Key`.

### Emoji reactions

- **Status emoji reactions** — a Misskey/Pleroma-style reaction store that is
  deliberately **separate from favourites**. Every serialized `Status` carries
  the same rollups under both ecosystem names — `pleroma.emoji_reactions`
  (Pleroma/Akkoma, what Husky and the Megalodon-family clients read) and
  `reactions` (the glitch-soc dialect) — each entry being
  `{name, count, me, url, static_url}`. `name` is a unicode emoji, a local
  custom-emoji shortcode, or `shortcode@domain` for a remote custom emoji.
  Reactions arrive as their own notification type, `pleroma:emoji_reaction`,
  which carries an extra `emoji` field; `types[]`/`exclude_types[]` accept that
  name. None of this is core Mastodon API, and vanilla clients ignore all of it.
  The write endpoints are the Pleroma/Akkoma dialect, with the glitch-soc pair
  as thin aliases over the same service and store, so the two can never
  disagree. All take `write` or `write:favourites`; the reads take `read` or
  `read:statuses` and accept anonymous callers (`me` is then always false):

  | Endpoint                                                     | Dialect           |
  | ------------------------------------------------------------ | ----------------- |
  | `PUT`/`DELETE /api/v1/pleroma/statuses/:id/reactions/:emoji` | Pleroma (primary) |
  | `GET /api/v1/pleroma/statuses/:id/reactions`                 | Pleroma           |
  | `GET /api/v1/pleroma/statuses/:id/reactions/:emoji`          | Pleroma           |
  | `POST /api/v1/statuses/:id/react/:name`                      | glitch-soc        |
  | `POST /api/v1/statuses/:id/unreact/:name`                    | glitch-soc        |

  The write endpoints return the affected `Status`; the reads return
  `{name, count, me, url, static_url, accounts}` in first-reaction order. A
  reaction this instance originates must be a **single emoji grapheme** or a
  shortcode naming an enabled local custom emoji — anything else is `422`. That
  is stricter than what is accepted inbound, deliberately: we have to be able to
  render and federate what we send.

  Inbound federation accepts both dialects at the per-user **and** shared
  inboxes: the litepub `EmojiReact` of FEP-c0e0 and a Misskey-style `Like`
  carrying `content`/`_misskey_reaction`, plus the `Undo` of either. A **plain**
  `Like` (no reaction content) remains an ordinary favourite at both inboxes:
  the shared inbox routes it, and its `Undo`, to `LikeJob`, which applies the
  same `likeRequest`/`deleteLike` as the personal inbox. It keeps only likes of
  local statuses, binds the Like's actor to the verified signer, and is
  idempotent (a Like delivered to both inboxes is stored once and notifies
  once). A group's `Announce(Like)` (Lemmy) is still dropped.

  **`Follow`, `Accept`, `Reject`, `Block` and the `Undo` of a Follow or Block
  are handled by one function for both inboxes**, `handleRelationshipActivity`
  (`app/api/inbox/handleRelationshipActivity.ts`). A personal inbox names the
  local account in its URL; the shared inbox finds it in the activity, or
  through the follow or block a bare id belongs to, on any domain this server
  hosts. There an activity about nobody here, or about a suspended account, is
  answered 202 without effect, and an `Accept` or `Reject` may also answer a
  quote request or a pending relay subscription. The inbound follow's id is made
  from the activity, so the same `Follow` at both inboxes at once is stored and
  notified once. An `Undo` that carries nothing but an id we do not store (the
  sender's own id of its Follow) names no account, so only the personal inbox
  can apply it. What the
  shared inbox still does not know is logged as "Shared inbox dropped
  unsupported activity shape", with the types and the sender's host.

  **Inbound `Flag` (a report another server forwards) is a local report.**
  Both inboxes route a `Flag` to `ReceiveFlagJob` (`lib/jobs/receiveFlagJob.ts`),
  which mirrors Mastodon's `ActivityPub::Activity::Flag`. The `Flag`'s `actor`
  must be the verified signer (Mastodon signs with its instance actor, an
  `Application`, so the reporter is an actor row, not a person). `object` is one
  id or an array. The local accounts it names are reported: one report is filed
  per LOCAL account (up to 20), skipping suspended ones as Mastodon does, and
  each report keeps only the LOCAL statuses owned by that account. A `Flag`
  naming no local account is ignored; Mastodon also accepts reports about
  remote accounts whose posts reply to local accounts, this server does not.
  Lemmy `Flag`s name only posts and communities, so they never match. A
  reporter whose domain has a domain block with `reject_reports` is ignored,
  whatever the block's severity. The report is stored through `createReport`
  with the sending actor as reporter, category `other`, the reported profile's
  domain in `reports.domain` and the `content`
  (capped at 5000 characters, as Mastodon does) as the comment, so it appears
  in `/api/v1/admin/reports` and the admin reports queue like any other. The
  reports table has no origin column: a report whose reporter is a remote actor
  is a forwarded one. There is no notification or push alert for new reports of
  either origin. Redelivery is absorbed by the queue job id (derived from the
  `Flag`'s id) and by skipping an unresolved report with the same reporter,
  target, comment and statuses, so identical reports from one server collapse
  into one while the first is unresolved (a deliberate deviation: Mastodon
  would file each). A `Flag` delivered by
  inbox forwarding (signer is not the actor) is dropped.

  **Outbound, a reaction is emitted as a Misskey-style `Like`** — the emoji on
  both `content` and `_misskey_reaction`, plus an `Emoji` tag for a custom one —
  because that is the only spelling every server family renders something for.
  The consequence is worth stating plainly: **on vanilla Mastodon your reaction
  arrives as a favourite.** Mastodon has no `EmojiReact` handler at all and
  drops that activity silently, while its `Like` handler ignores `content`, so a
  visible favourite is strictly better than nothing. On the Misskey family a
  favourite arrives as a `❤` reaction and a later reaction replaces it (their
  one-per-user rule). Reacting never favourites the post locally.

  Removal is where the single-shape compromise bites. A reaction-native
  receiver (Misskey family, Pleroma/Akkoma, another Activity.next) resolves the
  `Undo` by reaction content and removes exactly that emoji. Vanilla Mastodon
  resolves `Undo{Like}` by _(account, status)_ against the one favourite our
  reaction degraded into, so it can also clear a genuine favourite or the
  stand-in for another of your reactions. The `Undo` is sent regardless: the
  Mastodon-side effect is cosmetic on a server that never rendered the reaction
  and is recoverable by re-favouriting, whereas withholding it would leave the
  reaction stuck visible forever on exactly the servers that do render it.

  Reacting to a boost applies the reaction to the **boosted post**, matching how
  the rollups are serialized (an `Announce` wrapper reports no reactions of its
  own; they appear on `reblog`). A reaction past the per-actor cap of 8 answers
  `422` rather than a 200 that silently stored nothing.

  Known limitation: reactions are capped at 8 distinct emoji per actor per
  status, but the number of _distinct_ emoji on a status is not capped, and the
  rollups are serialized in full (twice — once per dialect) on every status.
  A federating peer with many actors can therefore inflate the size of a status
  entity. Storage is unaffected; the cost is response size. A per-status cap is
  deliberately out of scope — treat an abusive peer as a moderation/defederation
  matter for now.

### Quotes

- **Hosted quote-authorization stamps** — `GET /users/:username/quote_authorizations/:id`
  serves the FEP-044f `QuoteAuthorization` object for an approved quote; it 404s
  once the quote is revoked (the edge is no longer `accepted`).

### Bluesky accounts via Bridgy Fed

Bluesky accounts that have opted into [Bridgy Fed](https://fed.brid.gy/)
appear as ordinary ActivityPub actors on `bsky.brid.gy`, with the handle
`<bluesky-handle>@bsky.brid.gy` and the actor id
`https://bsky.brid.gy/ap/<did>`; following one and reading or replying to its
posts work as for any remote account. Account search with `resolve=true` on the
first page (`GET /api/v1/accounts/search` and the accounts part of
`GET /api/v2/search`, which the search page and the new-message recipient
search use) also accepts the forms people copy from Bluesky and resolves them
to the bridged actor (`parseBlueskyBridgeQuery` in
`lib/utils/accountHandle.ts`):

- a bare handle, with or without a leading `@` (`alice.bsky.social`,
  `@alice.example.com`): any DNS hostname whose last label starts with a
  letter and has at least two characters (Punycode TLDs such as `xn--p1ai`
  included);
- a profile link, `https://bsky.app/profile/<handle>` or
  `https://bsky.app/profile/<did:plc:…|did:web:…>` (plain `http://` links are
  accepted too).

The resolved account is added before the indexed results; it never replaces
them. A bare handle is first tried as a local username, and a local account
with that username wins: the bridge is not asked. A bsky.app link always goes
to the bridge. Only opted-in accounts resolve: for anyone else Bridgy Fed
answers 404 and the search returns the indexed results alone. Nothing is contacted when the
instance does not federate with `bsky.brid.gy` (a suspending domain block, or
allowlist mode without it). A searcher with a linked Bluesky account (see
[Linked Bluesky accounts](#linked-bluesky-accounts)) skips the bridge: the same
forms resolve to the native Bluesky account instead.

Settings → Other networks (`/settings/networks`) lets each profile share its
public posts on Bluesky; a profile with a Bluesky account of its own (linked
or hosted) does not see this section unless sharing is already on or being
set up, so it can still be turned off. Turning sharing on unblocks and follows
`@bsky.brid.gy@bsky.brid.gy`; turning it off asks for confirmation, then blocks
the bot and removes follows in both directions, asking Bridgy Fed to remove
the Bluesky copy and its followers. Enabling requires a profile picture, a
display name different from the username (case-insensitive), a username using
only letters, numbers, `_`, `-` and `~`, starting and ending with a letter or
number, and instance federation with `bsky.brid.gy`. Existing sharing can
still be turned off if these requirements stop being met; while the instance
does not federate with `bsky.brid.gy`, turning off only blocks locally, because
the Block cannot reach the bridge, so the Bluesky copy stays until federation
resumes and sharing is turned on and off again. Status comes from
stored relationships: Off when blocked or not following, Setting up while
the follow is requested, and On once accepted, with a link to
`<username with _ and ~ replaced by ->.<actor domain>.ap.brid.gy`.
Only fully public posts are copied; replies cross only to bridged posts, and
long posts are shortened to 300 characters. Locked profiles automatically
accept this specific bot’s follow-back while they follow it (requested or
accepted); other follow requests keep the usual approval rules. See the
[Bridgy Fed documentation](https://fed.brid.gy/docs) for requirements.

### Linked Bluesky accounts

Settings → Other networks also links a profile to a Bluesky account on any PDS
(bsky.social, a self-hosted PDS or another host), separately from Bridgy Fed
sharing. The code is in `lib/services/bluesky/`:

- **Bluesky sign-in (atproto OAuth).** The server is a confidential client
  (`private_key_jwt`, DPoP, PAR) through `@atproto/oauth-client-node`. Sign-in
  asks only for what this server uses (`BLUESKY_OAUTH_SCOPE` in `client.ts`):
  `atproto`, `repo:` create and delete on the record collections it writes,
  `blob:` for the image types it uploads, and `rpc:` for the `app.bsky`
  methods it calls (reads, plus marking notifications seen), each scoped to
  Bluesky's AppView (`aud=did:web:api.bsky.app%23bsky_appview`), plus
  optional scopes asked for apart from the rest, so a grant without them still
  counts as narrow (`BLUESKY_OPTIONAL_SCOPES`): `repo:app.bsky.feed.post?action=update`
  for edits sent to a post's copy, `repo:app.bsky.feed.postgate` for who may
  quote a copy, `repo:app.bsky.graph.block` and `rpc:` `muteActor`/`unmuteActor`
  for blocks and mutes, and `rpc:com.atproto.moderation.createReport` scoped to
  Bluesky's moderation service for reports. A call outside that set fails for
  a narrow link, so a new call means a new scope. A narrow link made before
  the postgate, block, mute and report scopes gets a "Sign in to Bluesky
  again" card in Settings › Other networks; until it signs in again those stay
  here. A sign-in whose server refused some of them dates its stored session
  (`moderationAskedAt`, kept on refresh), and the card stays hidden for a week
  (`BLUESKY_MODERATION_ASK_INTERVAL_MS`), so signing in again does not loop. Each stored session records whether it may rewrite a
  post (`bluesky_sessions.canEditPosts`, written with the session from its
  grant: an app password always may, an OAuth grant with the update scope
  may); a link made before the update scope was asked for sends
  no edits until it signs in again, and a session stored before the column
  existed counts as unable until its first read (any Bluesky call for that
  account) records what its grant allows.
  Each served domain has one client document
  (`GET /api/v1/bluesky/client-metadata-scoped.json`, a name kept from when a
  second, full-access client stood beside it), which lists only that set. A
  server that refuses an optional scope (`invalid_scope`) is first asked for
  the narrow set without the postgate, block, mute and report scopes, then
  without the update scope too, so the link stays narrow and only goes without
  those; one that refuses the client document or the required set gets no
  full-access fallback: sign-in points to an app password. A stored session
  records its client (`client: 'scoped'`); one without it was made by the old
  full-access client (`atproto transition:generic`), whose document is no
  longer served, so it cannot refresh: it gives no agent, as if there were
  no session (so cross-posts, syncs and jobs skip it as they do an unlinked
  account), the row is kept (its first read clears its
  `canEditPosts`, so no edit is offered for it), and Settings › Other
  networks shows a "Sign in to Bluesky again" card (with Bluesky sign-in set up here; else
  "Bluesky ended this session"). Signing in again replaces it; unlinking
  deletes it without a revoke, since nothing here can revoke that grant, and
  a pending sign-in that client started cannot finish.
  Every `app.bsky` call made with an OAuth session carries the `atproto-proxy`
  header naming that AppView, because the user's PDS forwards it there;
  `com.atproto` calls do not. A
  callback whose grant covers neither set is refused and its tokens revoked;
  if it was signing in again to a linked account, the link keeps its earlier
  session when the library left it (an app password, still alive, or a
  session of the old full-access client, which keeps asking to sign in
  again), and otherwise shows as ended until the next sign-in (an OAuth
  client revokes its own earlier grant as the new one arrives). A sign-in
  again to the same account that passes both checks but then fails on this
  server (a DID directory timeout, say) keeps the new grant for the same
  reason, and over an old full-access session too, since that one cannot be
  used.
  The sign-in's client metadata is
  `GET /api/v1/bluesky/client-metadata-scoped.json` (its URL is the
  `client_id`), its public keys `GET /api/v1/bluesky/jwks.json`, and the
  authorization server returns to `GET /api/v1/bluesky/callback`, which needs
  the signed-in actor that started the sign-in: the OAuth `state` carries that actor's id and a
  callback finished by another actor is refused. Each served domain is its
  own client (`client_id` on that domain): sign-in starts and returns
  on the domain the actor lives on (starting it from another served domain is
  refused with a pointer there, since the session cookie would be missing on
  return), and later calls use that domain's client. A
  DID another profile on the server holds is refused before the redirect,
  because finishing the sign-in makes the OAuth client revoke and replace the stored
  session for that DID; a user who switches accounts on the authorization
  server gets past that check, so the callback still refuses the link and
  session readers go by the session's own kind. The browser is only sent to
  an HTTPS sign-in page.
  The keys come from
  `ACTIVITIES_BLUESKY_OAUTH_PRIVATE_KEYS`; without them the metadata and JWKS
  routes answer 404 and only app passwords are offered.
- **App passwords** for a PDS without OAuth: the handle is resolved to its DID
  and PDS, and `com.atproto.server.createSession` is called on that PDS. Only a
  password in the app-password shape (`xxxx-xxxx-xxxx-xxxx`) is accepted, so a
  main password is never stored, the session must be for the resolved DID, and
  its access token must carry an app-password scope (`com.atproto.appPass…`),
  so a main password in that shape is refused too.
- **Storage.** `bluesky_accounts` holds one link per actor and one actor per
  DID (linking a DID another profile on the server holds is refused).
  `bluesky_sessions` holds the session by DID and `bluesky_oauth_states` the
  pending sign-ins (expiring after an hour), both encrypted with the server
  secret (`lib/utils/crypto`). Each stored session is tagged with its kind
  (`oauth` or `app_password`); readers go by that tag. Session refreshes,
  Home syncs and follow changes are serialized with rows in the shared lock
  table (`fitness_import_locks`, keys prefixed `bluesky`), held across
  instances: one refresh per DID (refresh tokens are single use), one sync
  per actor and one follow change per actor and target.
  When the PDS refuses the session the account shows "Bluesky ended this
  session" until it is linked again. Unlinking (and deleting the actor), or
  linking another DID, removes the link, the stored session and the follows,
  likes and reposts kept for it (their records live in the old DID's repository).
  A grant this server stops using is revoked at Bluesky, best-effort and
  stopping at a five-second deadline so it never blocks the action: on unlink,
  on profile deletion, when the link moves to another account, when signing in
  again replaces the old grant, and when a sign-in is refused. Unlinking
  revokes the OAuth grant or deletes the app-password session; the Bluesky
  account itself is untouched. Starting sign-in, linking with an
  app password and checking the handle share one rate-limit window per actor,
  since each reaches other servers and an app-password try is a guess against
  the PDS.
- **Following.** `POST /api/v1/accounts/:id/follow` and `/unfollow` on a
  Bluesky account (`https://bsky.app/profile/<did>`) write and delete an
  `app.bsky.graph.follow` record on the user's own PDS and keep its at:// URI
  in `bluesky_follows`, so it works from any Mastodon app and from the web
  follow button; both answer the usual Relationship, `following` read from
  `bluesky_follows`. Without a linked account (or after Bluesky ended the
  session) they answer 422 with a message pointing to Settings; following the
  linked account itself is refused, and a record already deleted on Bluesky
  counts as unfollowed. A follow the account already has on Bluesky (made in
  another app) is read through the PDS (`app.bsky.actor.getProfile` viewer
  state, then the record itself on the PDS, which must follow that account):
  Follow adopts its record instead of writing a second one, and Unfollow
  deletes it, even with no row here. When Bluesky refuses the lookup (4xx: an
  account deactivated or deleted, a record already gone) Follow writes a
  record and Unfollow still drops its own; an outage (5xx, 429) answers 502
  so the change can be retried. Until Follow is
  pressed such a follow reads as not following. A follow change that waits too long for another one
  on the same account answers 409 with a message to try again. The web follow
  button shows the route's `{ error }` message under the button. Account search
  with `following=true` counts `bluesky_follows` alongside accepted ActivityPub
  follows. The account's Bluesky followers are not copied in (a merged
  profile's lists are read live, see below), so `followed_by` is always false.
- **Profiles and search.** Bluesky accounts are stored as actors with the id
  `https://bsky.app/profile/<did>` and the handle `<handle>@bsky.app`, and are
  never fetched as ActivityPub. Stored Bluesky posts and accounts are shared
  by every user, so their content is read from Bluesky's public AppView
  (`public.api.bsky.app`, a constant that is never configurable), never from a
  user's PDS, which could answer anything for any DID. The AppView
  verifies a handle against its DID both ways; an account whose handle it
  could not verify (`handle.invalid`) is stored under its DID
  (`<did>@bsky.app`). For a signed-in actor with a linked account,
  account search with `resolve=true` (`GET /api/v1/accounts/search`, the
  accounts part of `GET /api/v2/search`) and `GET /api/v1/accounts/lookup`
  with `resolve=true` resolve a Bluesky handle (also as `<handle>@bsky.app`),
  DID or `https://bsky.app/profile/…` link from the AppView
  (`app.bsky.actor.getProfiles`; an answer for another account than the one
  asked for is refused) and put it first; a bare handle that is a
  local username still finds the local account, and lookup reads a bare name
  as a local username only. A stored `<handle>@bsky.app` is found without
  contacting Bluesky. The profile page `/@<handle>@bsky.app` shows the stored
  account and posts with the Bluesky butterfly mark and a short handle; for a
  viewer with a linked account it
  also refreshes the account and stores its newest posts (the AppView's
  `app.bsky.feed.getAuthorFeed`), each at most once per account per window
  whoever views it, and otherwise (or when Bluesky fails) shows what is
  stored. `GET /api/v1/accounts/:id/statuses` loads the author feed the same
  way on the first non-pinned page for a signed-in viewer with a linked account
  (subject to server policy, the shared per-actor rate window, a budget of
  30 per 15 minutes per viewer's account, and best-effort fallback) before reading the
  stored page. A signed-out visit to a Bluesky account this server has not
  stored is sent to `https://bsky.app/profile/<handle>`. Code:
  `lib/services/bluesky/profiles.ts`.
- **A merged profile per network.** A profile merged with its hosted Bluesky
  account (a valid `bluesky_profile_merges` row, see Who a hosted account
  belongs to under [Embedded Bluesky PDS](#embedded-bluesky-pds-preview))
  has an All networks · Fediverse · Bluesky menu at the end of
  its tab row (real links, `?network=activitypub|bluesky`, All by
  default; any other profile ignores `?network=`), which keeps the open tab.
  All is the profile's posts
  and the Bluesky account's in one newest-first list, a post and its Bluesky
  copy once (as the post); Fediverse is the profile as before the merge;
  Bluesky is the Bluesky account's posts, media and counts under the
  profile's header, without Gallery, Fitness and pinned posts. The Media tab
  follows the menu: under All it lists both accounts' media newest first,
  a copy's media once (as its post's), and its Load more pages both through
  `GET /api/v1/accounts/:id/media?network=all` (a `max_created_at` time
  cursor; this route is the app's own, so it takes `network` without a
  format). Under All the
  counts are the profile's (a post written only on Bluesky is not in them),
  so the post count says so ("Fediverse posts"); numbers are never added
  together, since a cross-posted pair would count twice. The header names the account
  ("Bluesky · @handle", which opens the Bluesky view), Follow follows the
  network on screen (the Bluesky account under Bluesky, disabled with "Link a
  Bluesky account in Settings to follow here" for a viewer without one), and
  Following and Followers open that network's list. Later pages come from
  `GET /api/v1/accounts/:id/statuses?format=activities_next&network=…`;
  a known `network` is ignored without that format (an unknown one is `400`,
  like the route's other parameters), so Mastodon apps keep the profile
  and the Bluesky account as two accounts, byte for byte as before apart from
  one server-added profile field, "Bluesky: @handle", on the fediverse
  account while the merge lasts (not in `source.fields`). The Bluesky
  address (`/@<handle>@bsky.app`, and its lists) sends the visitor to the
  profile's Bluesky view with a temporary redirect, decided from stored rows
  before any AppView read. For a signed-in viewer the merge shows while
  neither half is suspended and the account is not disabled; a signed-out
  visitor sees it (the menu, the header line, both Bluesky views, the
  redirect and the field) only while the hosted account is active (see
  Signed-in viewers only, apart from accounts hosted here, below), and otherwise the profile as it was before
  the merge. The Bluesky view of a merged profile is never indexed. Code:
  `lib/services/profiles/`.
- **Bluesky followers and following.** A merged profile's Followers and
  Following pages have a Fediverse · Bluesky menu in their header; the Bluesky
  lists are read live from the AppView (`app.bsky.graph.getFollowers` /
  `getFollows`), 50 a page with Load more (a page with no account to show
  fetches the next by itself, up to three in a row, rather than show an
  empty page), and only the listed accounts are
  stored (as actor rows with a `publicId`). `GET /api/v1/accounts/:id/followers`
  and `/following` read the same lists for a Bluesky account. Only a
  signed-in viewer triggers a read, only when the account is hosted here and
  its repo is effectively active (neither half suspended, disabled or being
  deleted, the repo on; one that moved out to another PDS is read like any
  account elsewhere) or the viewer has a linked account, within a budget
  of 30 per 15 minutes shared by the viewer's account's profiles; anyone else
  gets the stored rows as before (on the web, the list shows Bluesky as
  unavailable). A signed-out visitor of a merged profile's Bluesky list sees
  its count (the stored one), a prompt to sign in and "Open on Bluesky"
  (`https://bsky.app/profile/<handle>/followers|follows`, a new tab), and
  nothing is read from Bluesky. The `max_id` cursor is
  opaque: it names the DID and list it was issued for, and one sent for
  another is `400`; `Link` has `rel="next"` only. A failed read is "Bluesky
  isn't answering right now" with Try again on the web and `503 { error }` on
  the API (an exhausted budget `429`), never an empty list. The Home sync
  refreshes the account's own Bluesky actor row, so the counts a merged
  profile shows stay current for viewers who cannot trigger a read. Code:
  `lib/services/bluesky/graph.ts`.
- **Viewer moderation.** A linked account's own Bluesky mutes, blocks,
  hidden posts and muted words apply to what that one user sees here, never
  to the shared rows. Home sync reads the preferences once and skips such
  posts (and reposts by muted or blocked accounts) before they enter Home or
  notifications; entries stored earlier stay. A thread request reads the
  viewer state of its Bluesky posts with the viewer's session and drops the
  hidden ancestors and replies (never the opened post) and marks reply limits,
  which disable the reply control; a reply to a limited post is refused with
  HTTP 422 before anything is written. Each of these reads gives up after
  three seconds and then hides nothing. Code:
  `lib/services/bluesky/viewerModeration.ts`.
- **Labels.** A stored Bluesky post keeps the labels that count here
  (`statuses.blueskyLabels`): Bluesky Moderation's (`did:plc:ar7c4by46qjdydhdevvrndac`)
  and the author's own self-labels on the post, plus the account labels atproto applies to posts;
  other labelers' are ignored. The web UI applies them per viewer at render
  time, never to the shared row (`lib/utils/postModeration.ts`): a signed-in
  viewer with a linked account follows that account's own label preferences,
  read once per page load from `GET /api/v1/bluesky/label-preferences`
  (session only, with a short timeout and a per-viewer rate limit; on a
  timeout, a spent limit or any failure the page keeps the last answer that
  tab had, else Bluesky's defaults); everyone else gets Bluesky's
  defaults. A hide label leaves the post out of timelines and notifications
  (notification sync skips hide-labeled replies, mentions and quotes when it
  could read the viewer's preferences) and shows
  one "hidden by your Bluesky settings" row in a thread; a media
  label covers the media; any other warn label puts the post behind the
  content-warning card naming the labeler (a post with both keeps its media
  cover after the card's Show). The viewer's own posts are never
  covered, Show lasts for the view, and nothing is sent to Bluesky. The same
  media cover applies the `sensitive` flag of every other post, by Settings ›
  Preferences › Media display (`default` covers, `show_all` never, `hide_all`
  covers all media). Media shown outside its post follows the same decision,
  with a content warning covering the media since no post card carries it:
  in the profile Media tab and Gallery grids a covered item is a blurred
  tile with its label that a first tap uncovers, the full-screen viewer
  leaves out what is still covered, and a hidden post's media is left out;
  album and subject cards blur covered or hidden media with no label, and
  the map blurs by the `sensitive` flag and Media display only (map points
  carry no labels). The media reads, including
  `GET /api/v1/accounts/:id/media`, carry the post's `statusSensitive` and
  `statusBlueskyLabels` for this. The Mastodon API serves statuses
  unchanged. Code: `lib/utils/blueskyLabels.ts`.
- **Home sync.** The Bluesky sync sweep (see
  [Queues](architecture.md#queues--dead-letter-queue-dlq-management)), and a
  job right after an account is linked, run a `SyncBlueskyHomeJob` per linked
  account with a session whose actor may act (not suspended, disabled,
  unconfirmed or being deleted). It reads the newest posts of the user's
  Bluesky Home through their PDS (never more than it asked for, whatever the
  PDS answers) and stops at the first original post already in **this
  actor's** Home: post rows are shared, so one stored by another user's sync,
  as a reply's parent or from a profile does not end the walk. The PDS only
  decides which posts are in that user's Home: each post, its author and a
  reply's parent are read from the AppView (`app.bsky.feed.getPosts`) and
  stored as the AppView returned them. A post it does not return (deleted,
  blocked) or that cannot be stored (an id too long for its column) is
  dropped, and one failed post never stops the rest; media URLs that are not
  https are left out. Images and gallery images become attachments in their
  order; a video becomes one too, its poster image with a play mark that plays
  it in place, or opens the post on bsky.app when it cannot play here (a video
  without an https thumbnail and playlist is added to the text as a link instead; Mastodon API clients get it as a video
  of its HLS playlist), and a link card is added to the text as a link (the
  card's own URL). A quoted post becomes the post's quote edge
  (`status_quotes`, `accepted`; `deleted` when the AppView no longer has it,
  `revoked` when its author detached the quote), shown as a quote card and as
  the Mastodon `quote`; the quoted post is stored with it, one level deep (the
  post it quotes in turn gets only its edge), and a failure to store the
  quote never loses the post. The quote edge carries the quoted post's
  author and labels, so the web quote card applies the viewer's label
  settings to it as a feed does (a hidden one reads as unavailable and is not
  fetched, a warned one shows the warning instead of its text); the Mastodon
  `quote` is served unchanged. The text
  keeps a link to it
  marked `quote-inline`, which the card hides. A post stored before quote
  edges gets its edge, and its old link that mark, when it is met again. A
  post edited on Bluesky is
  rewritten here with its previous version kept in the status edit history, so
  it shows as edited like a local post. A post first stored here already
  edited gets its earlier versions from the AppView's
  `app.bsky.feed.getPostVersions` in a `FillBlueskyPostVersionsJob`
  (`lib/services/bluesky/postVersions.ts`), each superseded at the next
  version's `editedAt` (the newest at the status's own edit time), with the
  stored images and that version's alt text (or its media left unknown when
  they do not pair up); the job writes only while the post is still stored as
  that version and has no history yet, and writes nothing when the AppView
  answers with a version it cannot read. Until that history is filled, a
  store of the post within a day of its edit asks again, at most once an hour
  per version (`lib/services/bluesky/postVersionsQueue.ts`), so a failed job is
  retried by a later sync; under the inline NoQueue the job runs in the process
  and the store does not wait for it. A post
  labelled porn, sexual, nudity, graphic-media, gore or `!warn` (by its author
  or by Bluesky's moderation) is stored as sensitive, so its media is shown
  blurred; a label added after the post was stored is not picked up, and a
  post deleted on Bluesky stays here (Bluesky sends no delete signal to
  this server). The user's own copy of a cross-post is stored and added to
  their Home like any Bluesky post (the Bluesky view of Home shows it; the
  mixed Home shows the pair once, see Home under
  [Timelines & trends](#timelines--trends)), and each sync then stores the newest 50 of the account's own posts
  that are not here yet (`reconcileOwnBlueskyPosts` in
  `lib/services/bluesky/nativeCopies.ts`: a hosted repo's post records, or an
  outside link's posted cross-posts to the DID it holds now), read from the
  AppView, and rewrites a hosted post stored under another cid than its
  repo record's once the AppView returns the version the repo holds; one the AppView does
  not return yet is asked for again on the next sync, and a failure there is logged and never the sync error. A sync
  stopped by a relink leaves no error on the new link. The original post of a repost is shown (no boost row
  yet), sitting in Home at the time it was reposted. A synced post keeps its
  Bluesky time, so a client polling Home for newer posts can miss one that
  arrives late; reloading shows it, as with a delayed ActivityPub delivery.
  One sync per actor runs at a time across instances (a lock row; a run that
  finds it held is skipped), which also covers queues that ignore job ids.
  Settings shows when Home last synced and why the latest sync failed
  (`bluesky_accounts.lastSyncedAt` and `syncError`); a failure never fails the
  job, and the next sync tries again. Code: `lib/services/bluesky/sync.ts`.
- **Handles.** The linked state shows the handle, DID and PDS. A handle that is
  not under a domain the PDS hands out (`describeServer`'s
  `availableUserDomains`) shows the `_atproto.<handle>` TXT record it needs;
  "Check handle" resolves the DID again, stores its current handle and PDS,
  and reports whether the handle verifies and the TXT record is present.
- **A served domain as a handle.** An admin's linked profile can claim the
  served domain it lives on (never one with a port), one profile per domain:
  each domain under Admin › Served domains has its own. A claim counts only
  while its holder still lives on that domain and its account is an admin,
  with neither the account nor the actor disabled or suspended; otherwise it
  answers nothing, another admin can take it, and the holder can always let
  it go (Settings keeps showing such a claim as not in use, with a button to
  release it). `GET /.well-known/atproto-did` answers the claiming profile's DID as
  `text/plain` for the served host the request is for (the primary host when
  a proxy rewrites `Host` to an internal name, as everywhere else), and 404
  otherwise, so the handle can be set in the Bluesky app without DNS access.
  A domain a hosted account on this server holds as its handle cannot be
  claimed (409), and that hosted account answers for it instead (see
  [Embedded Bluesky PDS](#embedded-bluesky-pds-preview)).

- **Likes and reposts.** `POST /api/v1/statuses/:id/favourite` / `unfavourite`, `reblog` / `unreblog` on a Bluesky post write and delete an `app.bsky.feed.like` or `app.bsky.feed.repost` record on the user's PDS (`lib/services/bluesky/interactions.ts`), keep its at:// URI in `bluesky_interactions`, and add the usual local like or a local-only boost (an Announce row in the actor's timelines, never sent as ActivityPub: the send-announce and undo jobs and `enqueueDeliveries` refuse a Bluesky original), so `favourited`, `reblogged` and the web buttons work unchanged. A like or repost the account already made in another Bluesky app is read through the PDS (`app.bsky.feed.getPosts` viewer state, then the record itself, which must point at that post) and reused instead of writing a second one; undoing removes it even with no row here. Like/repost/reply counts are Bluesky's, set from the AppView view whenever a post is stored or read again. Errors answer like follows (422 not linked or not allowed, 409 a change already running, 502 a Bluesky outage). A followers-only reblog of a Bluesky post is refused (Bluesky has no followers-only posts); an unlisted one keeps the local boost unlisted. Deleting your own boost of a Bluesky post (`DELETE /api/v1/statuses/:id`) undoes the repost, and the Home network filter classifies a boost by its original. A boost of a Bluesky post is kept out of a recipient's Home when that post is already there or (for anyone but the booster) the recipient follows its author from here, and when the Home sync adds a post it takes any boost of it out of that Home (the boost stays on the booster's profile), so it shows once and undoing the boost never hides it. Unlike and unrepost still work when the instance policy blocks Bluesky (they only remove the user's own records); unlinking keeps the likes and boosts shown here and leaves the records on Bluesky.
- **Replies.** `POST /api/v1/statuses` with `in_reply_to_id` of a Bluesky post stores an `app.bsky.feed.post` reply (root and parent from the AppView) here as the linked account's post and answers with it at once; a `PostBlueskyReplyJob` then writes it to the account's PDS (`lib/services/bluesky/replyWrite.ts`), uploading its images first (the stored record names them in a placeholder embed the job replaces, as on a cross-post: an images embed up to 4, a gallery from 5, the first 4 when the PDS refuses the gallery; an image it cannot read or Bluesky cannot take fails the reply). The reply shows the images from this server, linked to their media rows so `DELETE /api/v1/media/:id` refuses one it uses, and only the first 4 once the PDS refused the gallery. It is never sent as ActivityPub. It must be public or unlisted (posted publicly either way), at most 300 graphemes and 3000 UTF-8 bytes, with no poll or content warning, and media only as up to 10 of the actor's own uploaded images (`media_ids`; any other media, or one that is not theirs, is refused) (422 with the reason otherwise; with images the text may be empty, and `sensitive` labels them `graphic-media` as on a cross-post); `@handle@bsky.app` (how Mastodon apps prefill a reply) is rewritten to `@handle`, and links, #tags and @handles (resolved on the AppView) become facets; a fediverse `@user@domain` (or a bare `@user` of the author's own domain) already stored here, at most 20 per reply, is linked as on a cross-post (below), never fetched, and is rewritten to a Bluesky handle only while the reply still fits. Every check that can refuse it (policy, the parent on the AppView, a reply-disabled or blocked parent, the rate limit, the linked account) runs before it is stored. Until Bluesky has it, the reply is addressed to its author only (`bluesky_records.cid` is empty and its recipients name the author; the API still shows it to its author as `public`, how it will be posted), so nobody else sees it, a like or repost of it is refused (`This reply is still being posted to Bluesky. Try again in a moment.`), as is a reply to or quote of it (`This post is still being posted to Bluesky. Try again in a moment.`, before the rate limit is spent), and deleting it removes it before it is written. The job writes it under a deterministic TID `rkey` picked when it was stored, adopting the record on a retry after a lost answer (`createOrRecoverPostRecord`, shared with cross-posts), then makes it public with the record's cid and refreshes it from the AppView. When Bluesky refuses it (a 4xx other than 429, an unlinked or changed account, an ended sign-in), or a write still not done after 30 minutes fails the last attempt the maintenance sweep queues for it, the reply is removed (unless the PDS turns out to hold the record after all: an unreadable answer, a transient failure on the last attempt, or an image that fails before a retry's write is first checked with `com.atproto.repo.getRecord` and the record adopted) and its author gets a `bluesky_reply_failed` notification (a `status` notification on the post it answered for Mastodon apps, a push alert, and an email under the “Bluesky replies not posted” toggle with the reason and the text, or a line saying the reply had images and no text) whose row shows the reason and the reply's text with Copy text (or says the reply had images and no text); the text is kept for 30 days in `bluesky_reply_writes`. If the stored reply cannot be read back for the answer, the route answers 422 with the reason when Bluesky already refused it (under the inline NoQueue the write runs inside the request), and otherwise 503 `Your reply is saved and is being posted to Bluesky. Refresh to see it.` (the web composer keeps the draft locked and never resends, for this 503 and the `Your reply is on Bluesky…` one alike; Bluesky replies are never queued offline). Replies and thread loads share a per-actor budget of 30 each per 15 minutes (429 for replies; a thread load over budget serves what is stored). The web composer counts to 300 and shows the warning under the box when replying to a Bluesky post, and its media picker takes images only, up to 10 (or the instance's media limit when lower); other media restored from a draft blocks Post until it is removed. `DELETE /api/v1/statuses/:id` on the account's own Bluesky post deletes its record. `PUT /api/v1/statuses/:id` on it (the linked or hosted account's own post, through a link that may rewrite a post, while `ACTIVITIES_BLUESKY_SEND_EDITS` is on) takes Bluesky's one edit within 5 minutes of the post's `createdAt`: `status` as plain text (the record's links, tags and mentions move with the text they cover while it is all still there, once each and not lengthened, keeping Bluesky's own reading of them; otherwise links, #tags and @handles become facets as for a reply; at most 300 graphemes and 3000 UTF-8 bytes), `language` (a BCP 47 code; it sets the record's languages only when the record lists none, since a post stored from Bluesky shows none here and Mastodon apps send their default with every edit), and the alt text of its images, gallery images or video (`media_ids`, when sent, must name the same images in the same order; `media_attributes` their descriptions; the alt text is written only when a description changed, and an edit whose alt text cannot be paired with the record's media is given up with a `bluesky_edit_not_shown` notification rather than sent without it); a change to the images, the content warning, the sensitive flag or visibility, a poll, an edit after the 5 minutes, or a second edit (one already taken here or shown in the post's history) is 422 with the reason (`lib/services/bluesky/ownPostEdit.ts`). Tries share a per-account budget of 30 in 15 minutes (429 past it). A cross-post's Bluesky copy and a reply still being written to Bluesky are refused like any other Bluesky post: the copy takes its edit from the post it copies. The edit is not stored: it claims the post's `bluesky_post_edits` row with the edited text in its snapshot, queues the same `EditBlueskyPostJob` as a cross-post's edit (which writes the claimed text, facets, language and alt text over the record Bluesky holds, keeping everything else) and answers the post as edited; the stored post is refreshed once the AppView shows the new version, and when it does not, the author gets the same `bluesky_edit_not_shown` notification, whose email quotes the edit. The status entity carries `blueskyOwnEdit` (`editWindowStart`, `editState`, `editReason`) for its author only while the post's 5 minutes are open (with the state and reason of an edit already made); the web post menu offers Edit post then, and its composer edits the record's own text (as `/source` gives it) with Bluesky's counter, keeps the images (alt text editable), hides the content warning, poll, visibility and cross-post controls, and shows `m:ss left to edit on Bluesky` or `Stays here: <reason>` beside the counter. Any other Bluesky post's edit is refused (`Edits are not sent to Bluesky.`). Scheduled replies to Bluesky posts stay refused. An `Idempotency-Key` is recorded with the stored reply, so a retry with the same key answers that reply (422 with the reason once Bluesky refused it; the 503 `Your reply is on Bluesky…` only for a key recorded before replies were stored first) instead of storing it again; one reply per actor is stored or written at a time. Opening a Bluesky post's thread, or a post whose Bluesky copy it is grouped with (status page or `GET /api/v1/statuses/:id/context`), as a linked viewer reads the (copy's) thread from the AppView (`app.bsky.feed.getPostThread`, at most once per post per window) and stores its posts. A read within the window costs the viewer nothing, and a viewer over budget never holds the window for others; a copy's thread is read only for a viewer who may read the post, from a per-viewer budget of its own (30 per 15 minutes), so opening cross-posted posts never uses up the budget for Bluesky posts.
- **Quotes.** `POST /api/v1/statuses` with `quoted_status_id` of a stored Bluesky post the viewer may read (or of a boost of one, which quotes the boosted post) is a quote of it on Bluesky, posted from the linked account exactly as a reply is (above: the same checks, limits, queue job, failure notification, Idempotency-Key and rate limit, with the checks' refusals worded for a quote; the busy, rate-limit and saved-but-unread answers keep the reply wording), and never a fediverse post: no `in_reply_to_id`, or one of a Bluesky post too (a reply that quotes). The record embeds the quoted post (`app.bsky.embed.record` with its uri and the AppView's cid; with images, `app.bsky.embed.recordWithMedia`, the images as on a reply). It is refused (422) when the quoted post's postgate stops new quotes or Bluesky does not show it to the viewer (`viewer.embeddingDisabled`, or left out of `app.bsky.feed.getPosts`; as for a reply's reply-disabled check, the quote goes ahead when that read fails or times out), when the AppView no longer has it, when scheduled or backdated, and when a reply to a fediverse post quotes a Bluesky post or a Bluesky reply quotes a fediverse one. The stored quote carries its quote edge (`accepted`) and the `quote-inline` link from the start, as a synced quote does, so the web quote card shows it at once; a failure is called a quote in its notification row and email (`bluesky_reply_failed`, opening the quoted post). The web post menu offers Quote post on a Bluesky post once the viewer's linked account is known, and the composer quotes in the reply's Bluesky mode (`Quoting on Bluesky as <handle> · public`). Mastodon apps still see `quote_approval.current_user: denied` on Bluesky posts.
- **Posting to Bluesky.** A new public post (a note or a poll, from the web app, `POST /api/v1/statuses`, a scheduled post, or an automatic fitness post once its file is processed) is also posted to the linked account when `bluesky_crosspost` is true, or, when it is omitted, when the account's `crosspostByDefault` is on (Settings › Other networks; the session-only `GET`/`PATCH /api/v1/bluesky/account`). Unlisted, followers-only and direct posts never are, and a reply only when its parent is the actor's own post that was posted there (it continues that thread). Creating the post claims a `bluesky_crossposts` row and queues a `CrosspostBlueskyJob` (`lib/services/bluesky/crosspost.ts`), so posting here never waits on or fails because of Bluesky; the job posts only a pending row, inside a per-actor lock, writes the post under a deterministic TID `rkey` derived from the status (adopting the existing record via `getRecord` if a retry hits a duplicate after a lost answer), and records the record's URI right after Bluesky accepts it, so a retry never posts twice. The copy is the post's text as plain text (Markdown links become their text and URL) with link, #tag and Bluesky @handle facets. A mentioned account (the post's mention tags, at most 20, `lib/services/bluesky/fediverseMentions.ts`) with a provable Bluesky identity (a Bluesky or Bridgy Fed Bluesky actor, a profile merged with a hosted account while signed-out visitors may see that merge, or the author's own linked account; never another account's private link) becomes a mention facet, its text rewritten to `@<handle>` when the handle is known; any other account keeps its text with a link facet to its profile (the actor id, or `/@username` for a local one); a self-reply drops its leading mentions of the author unless that would leave no text; over 300 graphemes or 3000 UTF-8 bytes it is cut at a sentence end (else a word, else a grapheme) followed by "…" and the post's URL. Up to 10 images (only the post's own uploaded files; each read from its media row, never from the attachment URL; up to 4 as an `app.bsky.embed.images` embed, 5 to 10 as an `app.bsky.embed.gallery`, and when the PDS refuses the gallery with a 400 the first 4 as an images embed with the post's URL; an images embed only ever carries the post's first 4, so one that cannot be read leaves a gap rather than a later image) go as blobs re-encoded to at most 2,000,000 bytes (a link card's thumbnail stays at most 1,000,000 bytes) with their alt text (only JPEG, PNG, WebP, GIF and AVIF, under the same pixel limits as uploads) (a sensitive post's images carry the `graphic-media` self-label); more than 10 images, a video, audio or a fitness route map add the post's URL instead; an activity post whose file finished processing with a distance also gets a stats card as its last image while the copy has room (the only image of a post with no photos, else after up to 9; a refused gallery falls back to the first 4 photos without it): a 1200×675 PNG (`lib/services/bluesky/statsCard.ts`, drawn by `statsCardImage.ts`, which turns every word into paths with Inter from `@fontsource/inter` because the production image has no fonts) showing the sport, the post's first line without its emoji (else the file's description; left out when it has a letter outside Inter's Latin, Greek, Cyrillic and Vietnamese sets), distance, moving time, climbing (never for a swim) and average speed or pace, the activity's date in UTC and the actor's domain, never a map or anything from the GPS track; its alt text starts `Stats card: `, by which (with its 1200×675 size) an edit keeps it last with its own alt text, it alone never carries the `graphic-media` label nor makes the copy link back, and a card that cannot be drawn, or whose upload Bluesky refuses, is logged as an error while the copy goes without it, but a passing upload failure or an ended or changed session fails the copy as a photo's would; with no images the post's link preview becomes an external card; an accepted quote of a publicly readable post adds the quoted post's URL, unless that post has a posted copy of its own on Bluesky, anyone may quote it here (`quote_approval_policy` public) and Bluesky confirms the account may quote that copy (`app.bsky.feed.getPosts` through the account shows it without `viewer.embeddingDisabled`; a gate this server could not keep in step still counts): then the copy quotes that copy for real (`app.bsky.embed.record` with its uri and cid, or `app.bsky.embed.recordWithMedia` with the images or link card beside it) instead of linking it, waiting for a copy still being posted, or one Bluesky does not show yet or cannot answer for, as a reply waits for its parent, and linking it once the quote's own copy has waited 30 minutes (at once when the queue runs inline; a session Bluesky ended fails the copy at once); an edit keeps the embed and does not add the URL; a post with a content warning sends only the warning and the URL; a poll adds "Vote here:" and the URL. The owner sees the state as `bluesky_crosspost` (`pending`, `posted` with the bsky.app URL, or `failed` with the reason) on the status entity and in the post's menu, and `POST /api/v1/statuses/:id/bluesky_crosspost/retry` retries a failed one (a copy still pending after 30 minutes, say after its job gave up, shows as failed with "Bluesky did not answer. Try again."). A cross-post is pinned to the DID of the account it was queued for: if the actor unlinks that account and links another before it posts, the job marks it failed ("The Bluesky account changed; this post was not cross-posted.") instead of posting to the new account, Retry refuses it, and its copy is not deleted through the new account. A post that only followers, or nobody, may quote (its `quote_approval_policy`) gets a copy nobody may quote on Bluesky, which has no followers-only rule: an `app.bsky.feed.postgate` record with the copy's `rkey` and a `disableRule`, written right after the copy, rewritten when `PUT /api/v1/statuses/:id/interaction_policy` changes the setting (a `SyncBlueskyPostgateJob`, `lib/services/bluesky/postgate.ts`, which keeps the gate's other keys, such as quotes detached on Bluesky) and deleted with the copy; a link without the postgate scope leaves its copies quotable; once it signs in again, a copy posted before then gets its gate when its quote setting next changes. Deleting the post, or narrowing it from public, deletes the copy (`DeleteBlueskyCrosspostJob`, including for an unconfirmed pending/posting/failed row using its deterministic record key when an account is linked; a copy whose creation finishes after the post's row is gone is removed right away); a suspended, disabled, unconfirmed or deleting actor's posts are never sent, and visibility is checked again just before posting. An edit of the post (`PUT /api/v1/statuses/:id` or the web composer) is also sent to its copy when Bluesky can take it: Bluesky's AppView takes one edit per post, within 5 minutes of the copy (counted here from the cross-post row's creation), that changes only the text (a content warning's own text included), language or image alt text, or adds the `graphic-media` label (`lib/utils/blueskyEditEligibility.ts`); any other edit, a poll's, an edit through a link that may not rewrite a post (an OAuth grant without the update scope, see Linked Bluesky accounts; an account hosted here always may), and every edit once `ACTIVITIES_BLUESKY_SEND_EDITS` is `false` stays here, and the web composer says which beside the counter; once an edit that changes the images or the content warning has stayed here, later edits stay here too, even one that puts the post back as it was (the composer gives that edit's reason, or the reason Bluesky kept an earlier version). Such an edit claims the copy's one edit (`bluesky_post_edits`, keyed by its at-uri) and queues an `EditBlueskyPostJob` (`lib/services/bluesky/postEdit.ts`), which rebuilds the record's text, facets (a facet whose link, mention or tag is unchanged keeps the record's own object, such as the `$type` Bluesky's app writes, with only its byte range moved), language, alt text and label from the post as it is when the job runs, keeps everything else (the images, a link card, the reply refs, `createdAt`) byte for byte, writes it with `com.atproto.repo.putRecord` and `swapRecord` (the version being edited), unless the AppView would refuse it as an edit (its rule, ported in `lib/services/bluesky/postEditRule.ts`: only the text, languages, any alt text, the facets' byte ranges and added self-labels may change, so an edit that adds, removes or changes a link, mention or tag is given up unwritten with the reason), and reads `app.bsky.feed.getPosts` for up to 15 seconds until the AppView shows the new cid; then the copy here is refreshed and the cross-post row takes the new cid. An edit that changes nothing the copy shows frees the claim; a retry after a lost answer adopts the record it wrote. When the AppView does not show it, the copy was changed elsewhere, a later edit here changed the images or the content warning before the job wrote, the job would have written after the five minutes, or Bluesky refused it (an edit still unsent after 30 minutes is given up by the maintenance sweep), the author gets a `bluesky_edit_not_shown` notification (a `status` notification on the edited post for Mastodon apps, a push alert, and an email under the “Bluesky kept an earlier version” toggle) whose row shows the reason, the post as it reads here and a link to its copy on Bluesky. The copy is stored here as the account's own Bluesky post (in the user's Home, grouped with the post), and what happens to it on Bluesky is about the copy: a like or repost of it notifies on the copy (Notifications shows it with the Bluesky butterfly mark and opens the copy, a group of its own beside the post's fediverse likes; a Mastodon app gets the copy as the notification's status), and a Bluesky reply to it is stored as a reply to the copy. While the post and its copy are a grouped pair (the author still holds the DID it was posted to), the post's page and `GET /api/v1/statuses/:id/context` show signed-in viewers one thread: the post's own replies and the copy's (read from the AppView first, as for a Bluesky post), each once, the top-level ones in time order, each Bluesky reply with the butterfly mark in its header; a reply to the copy is returned as a reply to the post (`reply` and `in_reply_to_id` name the post, in the response only), and the Bluesky copy of the author's own self-reply is left out, its replies shown under the self-reply (`getStatusContext`). Bluesky replies do not count in the post's public reply total and are not shown signed out. Opening the copy shows its Bluesky thread only. Rows stored before this (a Bluesky reply under the post, a like on the post) keep working and are moved by the repair in `scripts/maintenance/reconcileBlueskyNativeCopies.ts`. Deleting the post, or narrowing it from public, also removes that local copy at once while the actor still holds the DID it was posted to (`DeleteBlueskyCrosspostJob` removes it again after the remote delete), and leaves a tombstone (`bluesky_record_tombstones`), so a stale AppView answer from a Home sync, a thread or an author feed cannot store it again; cross-posting the same post again, which writes the same deterministic record key, clears it. After an unlink, a relink or a split the copy is a separate post and stays. Deleting the profile removes the copies of its cross-posts to the DID it still holds the same way. Deleting the copy itself here (`DELETE /api/v1/statuses/:id` on the Bluesky status) tombstones it too and removes the post's cross-post row, so the post no longer reports a dead copy as posted. In the web composers the butterfly toggle ("Also post to Bluesky", among the tool buttons) turns cross-posting on or off for that post: an outline when off, filled on the orange tint when on, and greyed out with "Only public posts go to Bluesky." as its tooltip and description for a post that is not public. While it is on, "Longer than Bluesky's 300 characters…" shows next to the counter.
- **Notifications.** Each Home sync also reads the account's `app.bsky.notification.listNotifications` and adds likes, reposts, replies, mentions, quotes and follows as notifications here, from the Bluesky account, with the usual push and email settings (`lib/services/bluesky/notifications.ts`); in the notification policy a Bluesky account counts as followed when it was followed from here (a follow made only in another Bluesky app counts once Follow is pressed here), always passes the not-followers filter (followers are not copied in) and is never treated as a new account (its stored creation time is not its age). It starts from the link time (`bluesky_accounts.notificationsSeenAt`, first the link's `createdAt`; accounts linked before notifications existed start from that upgrade; older ones are not copied), reads at most 200 per sync (a larger burst keeps the newest 200), re-reads every author and post from the AppView and checks on it that a reply, mention or quote really targets the account, skips one the AppView does not return, skips a quote or mention made by the Bluesky copy of a post here that already quotes the user's post or mentions the user here (that post notified them here already), retries one that fails to store on the next syncs and skips it after three tries, and never creates the same one twice; a failed push or email never undoes one. A failure is shown in Settings as the sync error until a later sync succeeds. A follow is notified once per Bluesky account (an unfollow and refollow does not notify again while its earlier follow notification is still here). Marking notifications read here (the web app's mark-read or a Mastodon app's notifications marker) also clears the account's unread count on Bluesky (`app.bsky.notification.updateSeen`, `lib/services/bluesky/notificationsSeen.ts`): Bluesky's seen time moves forward to the newest notification copied here that is now read, never to a later time and never back, after the response and never failing the local read.
- **What stays local.** Reacting to a Bluesky post (including unreacting) is refused with 422 and an `{ error }` saying it is not supported yet (the reaction routes), and the web action bar hides it. Bluesky statuses serialize `quote_approval` as `{ automatic: [], manual: [], current_user: "denied" }`, so Mastodon 4.5 clients do not offer quoting, although a quote of one is taken (Quotes, above) and the web post menu offers it. `Status.text` returns plain text (preserving links and line breaks, without appending `bsky.app` URLs after mention or hashtag facets) rather than the stored Bluesky HTML, and `GET /api/v1/statuses/:id/source` the record's own text, the text an edit changes (each link as it shows, without the links added for a quote, a link card or a video), and media attachments without known dimensions omit `meta` entirely (including any `focus` point) while image `preview_url` falls back to `url` when no separate thumbnail is stored. Account aliases (`POST /api/v1/accounts/aliases`) and outgoing moves or redirects (`POST /api/v1/accounts/migration`) refuse Bluesky targets with 422 `Bluesky accounts can't be used for account moves.`. Inbound actor `movedTo` and `alsoKnownAs` values pointing at Bluesky ids or `bsky.app` URLs are dropped on ingest (`getPersistableProfile`), and account serialization skips any stored Bluesky `moved` target. Inbound ActivityPub likes, reactions and Announces aimed at a Bluesky post are dropped regardless of addressing, and an inbound ActivityPub reply to one is stored without the reply link, so a Bluesky post is never an ancestor of an ActivityPub status. Blocking, unblocking, muting, unmuting and reporting a Bluesky account send no ActivityPub activity (no SendBlock, SendUnblock or SendFlag job; those jobs, the send-interaction helpers and quote jobs return early for a Bluesky target or post). They reach Bluesky from the user's linked or hosted account instead, when its grant allows it (`lib/services/bluesky/moderation.ts`, the `blocks`, `mutes` and `reports` features of an OAuth grant; an app password and a hosted account always may): a `SyncBlueskyRelationJob` re-reads the block or mute here under a lock and makes Bluesky match: an `app.bsky.graph.block` record, found in the user's own repo (`listRecords`, which shows a write at once, unlike the AppView) and through `getProfile`'s `viewer.blocking`, written only when none exists and every one of them deleted on unblock, never one in another repo; `muteActor` / `unmuteActor` for a mute without an end. Bluesky's mutes have no end, so a timed mute stays here (`applyMute` queues a sync only when a mute without an end is made, applied again, replaced or removed, so a timed mute here never undoes a mute made in Bluesky's own app), and blocks and mutes from imports follow the same path (an import leaves a mute it would not change alone). A request Bluesky refuses (a 4xx other than 401, 408 and 429) is logged as an error and not retried. A report reaches Bluesky only with `forward_to_bluesky: true` (the web dialog's "Also send to Bluesky moderation", ticked by default), never with Mastodon's `forward`, whose copy is anonymous while a Bluesky report names the reporter; the report's `forward` records it. It queues a `SendBlueskyReportJob` that calls `com.atproto.moderation.createReport`: a linked account through its PDS's proxy to Bluesky's moderation service (`did:plc:ar7c4by46qjdydhdevvrndac#atproto_labeler`, the audience the report scope names), a hosted account to `ACTIVITIES_BLUESKY_MODERATION_URL` and `_DID` with service auth. It sends the first reported status that is a stored Bluesky post of that account as a `strongRef`, otherwise the account as a `repoRef`, with spam, violation and other mapped to Bluesky's reasons and legal sent as a violation. The Block, Mute and Report dialogs say what reaches Bluesky, or link to Settings › Other networks to sign in again when the grant lacks it. Forwarding a report about a non-Bluesky remote account leaves Bluesky status ids out of the forwarded Flag. Outbound ActivityPub requests refuse any `bsky.app` host both on the initial URL and on any redirect hop (`signedActivityPubRequest` and `isFederatedRedirect`), delivery fan-out (`enqueueDeliveries`) refuses any activity whose `object`, `object.object` or `target` names a Bluesky id or `bsky.app` URL as well as any `bsky.app` inbox, notifications are never addressed to a Bluesky account, bulk-import follows refuse Bluesky ids, and an unstored Bluesky post is never fetched as ActivityPub (parent backfill skips it); its status page fetches it from the Bluesky AppView only for a signed-in viewer with a linked account, on that viewer's thread budget, sends a signed-out visitor to the post on bsky.app, and 404s otherwise.
- **Signed-in viewers only, apart from accounts hosted here.** Bluesky accounts and posts are shown to signed-in viewers, and to a signed-out visitor only for an account hosted on this server while it is active (`isHostedBlueskyActorPublic`, `lib/services/bluesky/hostedPublic.ts`: the repo is on a domain whose embedded PDS is on and its effective status is `active`, so not turned off, suspended, disabled, unapproved, unconfirmed, being deleted or moved out, and its merge row is still there). The public rule (`isStatusPubliclyReadable`, `lib/services/statusAccess.ts`) is unchanged: a Bluesky post or a boost of one is never publicly readable (for a boost the SQL `publiclyReadable` forms agree), because the same rule decides federation (boost addressing, the outbox and its count, `replies`, `likes`, `shares`, featured, oEmbed), so no Bluesky id reaches ActivityPub. Beside it, `canActorReadStatus` for a missing viewer (and `filterReadableStatuses`) also accepts `isHostedBlueskyStatusPublic`: a public Bluesky post, never a boost of one, whose author row has an account here (the hydrated `blueskyHosted` flag) while that account is active. So every status surface that goes through it (a status and its history, context, thread, favourited-by, reblogged-by and quotes, and a status page's ancestors and replies) still hides every other Bluesky post without a viewer: a reply or a parent by an account that is not hosted here, a quote of one, and every boost of a Bluesky post. Who liked or reacted to a Bluesky post (`GET /api/v1/statuses/:id/favourited_by` and the Pleroma `reactions` routes) is listed to a signed-in caller only, even for a hosted account's post a visitor may read: a local liker's Bluesky like would tie their fediverse profile to their Bluesky account. A hosted account's post page shows the post signed out, with none of its Bluesky replies (they are read signed-in only), and one muted line, "Sign in to see replies from Bluesky", when any are stored; any other Bluesky status page redirects a signed-out visitor to the post on bsky.app, and a boost of a Bluesky post 404s. A signed-out visitor of any other Bluesky profile gets the redirect card to bsky.app. Without a viewer (a session or a valid token), `GET /api/v1/accounts/:id`, `GET /api/v1/accounts/:id/statuses`, `GET /api/v1/accounts/:id/media` and `GET /api/v1/accounts/lookup` answer 404 for a Bluesky account that is not hosted here and active (for one that is, they answer as for any account, and nothing is read from the AppView); `GET /api/v1/accounts/:id/followers`, `GET /api/v1/accounts/:id/following`, `GET /api/v1/accounts/:id/featured_tags` and `GET /api/v1/accounts/:id/endorsements` answer 404 for every Bluesky account, and `GET /api/v2/search` leaves Bluesky accounts out (its status search already needs a viewer). The public `GET /api/v1/accounts?id[]=` batch leaves Bluesky accounts out for everyone, and `GET /api/v1/directory` never lists them (one user's Home sync would otherwise fill everyone's directory); `bsky.app` is not listed in `GET /api/v1/instance/peers`. Bluesky profile and status pages, a merged profile's Bluesky view and its Bluesky follower lists are never indexed, and a Bluesky post page carries no structured data, no oEmbed discovery link and no post text in its description: a copy must not compete with its original. A signed-out visitor sees a merged profile's switch, Bluesky line and Bluesky posts, and its Bluesky address redirects to the profile's Bluesky view, under the same rule; otherwise they see none of it and the address keeps the redirect card to bsky.app. `resolve=true` lookups of a Bluesky handle on v1 lookup and search share the v2 search resolve budget (and need a viewer), and author-feed loads (`loadBlueskyAuthorFeed`, used by profiles and `GET /api/v1/accounts/:id/statuses`) enforce a budget of 30 per 15 minutes shared by the viewer's account's profiles (over budget skips the AppView read and serves stored posts); Bluesky follower and following reads have a budget of the same size and shape of their own. A signed-out visitor never triggers an AppView read.
- **Instance federation policy.** Bluesky follows the instance policy for `bsky.app` (`canFederateWithDomain`, as Bridgy Fed sharing does): in allowlist mode without `bsky.app`, or with `bsky.app` blocked, linking a new account, checking the handle and following are refused with 422 `This server does not allow Bluesky.`, Home sync records that as its error and stores nothing, and handle search (which then falls back to the Bridgy Fed copy, as without a link), profile refresh, author feeds and follower lists do not reach Bluesky. Existing links, stored rows and unfollowing are kept.

### Embedded Bluesky PDS (preview)

- **Config & host rules.** Enabled per served domain via `ACTIVITIES_BLUESKY_PDS` (off by default; unset or malformed values leave it off, and empty `allowEmails`/`allowActors` lists allow nobody). Each enabled served domain uses its own dedicated PDS hostname (`did:web:<hostname>`) that must never collide with any served domain (`ACTIVITIES_HOST`, concrete `ACTIVITIES_TRUSTED_HOSTS`, active Admin › Served domains rows, or another configured PDS domain); colliding requests log a one-time warning and answer `404`. Requests whose raw `Host` header names a different served domain of the instance are also refused (`404`) so client-supplied `X-Forwarded-Host` / `X-Activity-Next-Host` cannot spoof PDS routing behind a `Host`-preserving proxy, and host resolution fails closed (`404`) whenever the served-domain snapshot has not loaded yet, is stale, or failed its last refresh.
- **Routing & proxy.** Hostname-only: `/.well-known/did.json` and `/xrpc` / `/xrpc/*` answer only when the request's raw host matches an enabled PDS hostname, returning `404` on the primary host, disabled domains, and all other hosts without reading or writing any PDS table. With `ACTIVITIES_PDS_GATEWAY_SECRET` set, a PDS hostname the raw `Host` does not name also needs the gateway's `X-Activity-Next-Gateway` proof (see [Production routing: the PDS gateway](setup.md#production-routing-the-pds-gateway)). Only canonical single-segment `/xrpc/<nsid>` paths bypass `proxy.ts`; `/xrpc/` is `308`-redirected to `/xrpc` by `next.config.ts` before reaching the route; bare `/xrpc` and multi-segment `/xrpc/*` paths stay behind `proxy.ts` (out of document nonce generation and Server Action dispatch) and are caught by `app/xrpc/[[...nsid]]/route.ts` with `404` so `/xrpc` and `/xrpc/*` never fall through to page routes; non-canonical `/xrpc` spellings (percent-encoded, mixed-case, duplicate leading slashes, or `/xrpc.`) answer plain `404` (no HTML, no nonce) directly from `proxy.ts`. Every XRPC and `/.well-known/did.json` response emits `Cache-Control: no-store`, `Vary: Host, X-Forwarded-Host, X-Activity-Next-Host`, and `Strict-Transport-Security` on HTTPS responses. A browser app on another origin (the Bluesky web app) reads a PDS hostname's answers through CORS: they carry `Access-Control-Allow-Origin: *` and never `Access-Control-Allow-Credentials` (the plain `404` of a refused host carries neither). The preflight (`OPTIONS`) allows the request headers its `Access-Control-Request-Headers` names, as the reference PDS does, because those apps send headers of their own (`x-atproto-session-id`, `x-atproto-bsky-topics`) and add more over time; one that names none, or anything that is not a list of header names, is allowed `authorization`, `content-type`, `atproto-accept-labelers`, `atproto-proxy` and `dpop`. A preflight answer adds `Access-Control-Request-Headers` to `Vary`.
- **Endpoints.** On an enabled PDS hostname, `/.well-known/did.json` serves the `did:web` document pointing `#atproto_pds` at `https://<hostname>`, and `/xrpc/<nsid>` serves public read endpoints (`com.atproto.server.describeServer`; `com.atproto.repo.describeRepo`, `getRecord`, `listRecords`; `com.atproto.sync.getRepo`, `getRecord`, `getBlocks`, `getLatestCommit`, `getRepoStatus`, `listRepos`, `listBlobs`, `getBlob`) scoped strictly to repositories belonging to that PDS's served domain (handle resolution accepts a repo's stored handle, or for a repo without one its actor's current `<username>.<domain>`, never retired `actor_handles`). The sign-in, account, proxy and write methods below answer while the domain allows app sign-in; unrecognized XRPC methods answer `501 MethodNotImplemented` on an enabled PDS hostname (and `404` elsewhere). `GET /xrpc/_health` returns the build `version` and answers `503` with that version when the database probe fails (concurrent probes coalesce and both success and failure are cached for 2 seconds, logging at most one error per failed window). `describeServer` reads the database for the served domain’s resolved identity (`resolveDomainIdentity`, falling back to server settings; answering `500 InternalServerError` without a database), reports `blobUploadLimit` in bytes, and publishes its privacy-policy and terms-of-service URLs in `links` and contact email in `contact` (omitting unset values, so an unset contact email gives `contact: {}`). Availability-checked repo and sync reads use `RepoNotFound` for a missing or deleted repo, `RepoDeactivated` for a deactivated repo, and `RepoTakendown` for a taken-down repo. `listRecords` uses `InvalidRequest` for a repo it cannot list.
- **Limits.** `com.atproto.sync.getBlocks` caps requests at 100 CIDs and streams blocks in byte-bounded pages (without reading block bytes on `HEAD`), `com.atproto.sync.getRepo` streams CAR blocks in bounded block/byte batches without caching the repo in memory, `com.atproto.repo.describeRepo` caps returned `collections` at 1,000, and `com.atproto.repo.listRecords` fetches record blocks in pages under a byte budget and stops early with a cursor when hit. `com.atproto.sync.*`, `getBlob`, `com.atproto.repo.*` and `com.atproto.identity.resolveHandle` reads enforce the reference PDS's public read limit: one shared per-client bucket of `3,000` requests per 5 minutes for every one of them except `com.atproto.sync.getRepo`, which does not consume it and has its own `6,000` per 5 minutes (when `ACTIVITIES_TRUST_PROXY_IP_HEADERS=true` — also pin `ACTIVITIES_TRUST_PROXY_IP_HEADER` to the single header your proxy overwrites, such as `cf-connecting-ip`, `x-real-ip`, `fly-client-ip`, `true-client-ip`, or `x-forwarded-for` behind a single append-only proxy where the right-most entry is read; see [Environment Variables Guide](environment-variables.md#proxy-configuration); behind the PDS gateway, the `X-Activity-Next-Client-IP` it passes with a valid proof is the client address instead), falling back to a high shared circuit-breaker limit per endpoint group (`15,000` per 5 minutes for `sync`, which `getRepo` shares, and `30,000` per 5 minutes for `getBlob` and `repo`, which `resolveHandle` shares) and a one-time warning when no trusted client key is available, answering `429 RateLimitExceeded` with `Retry-After`. Rate-limited XRPC responses expose `RateLimit-Limit`, `RateLimit-Remaining` (at least zero), `RateLimit-Reset` (epoch seconds) and `RateLimit-Policy` (`<limit>;w=<window in seconds>`) to browser clients when the bucket is keyed to the caller (their trusted client IP or authenticated session/account), reporting the refusing or tightest caller-keyed bucket. Shared, anonymous-fallback, domain-wide, and account-wide login buckets omit `RateLimit-*` while still enforcing `429 RateLimitExceeded` with `Retry-After`.
- **Blobs.** `com.atproto.sync.getBlob` (and S3 blob uploads) serve a canonical `Content-Type` inline only for safe raster images (`image/jpeg`, `image/png`, `image/webp`, `image/gif`, `image/avif`); all other types (including SVG and HTML) are delivered and stored as `application/octet-stream` with `Content-Disposition: attachment` alongside `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; sandbox`. `getBlob` answers `400 BlobNotFound` when no record references the requested CID and `400 InvalidRequest` when a referenced file is missing from storage.
- **Storage & keys.** Repository metadata, IPLD blocks, record indexes, sequenced commit events, and blob metadata live in PostgreSQL/SQLite (`pds_*` tables), with per-repo secp256k1 signing keys encrypted at rest via AES-256-GCM under a subkey derived from `ACTIVITIES_SECRET_PHASE`. Raw blob bytes live in the configured media storage under the reserved `pds-blobs/` prefix (never served by `/api/v1/files/*` or any public media hostname).
- **Firehose & relay crawl.** Running the standalone build with `node pds-server.js` (instead of the default `node server.js`) serves the ATProto event stream at `/xrpc/com.atproto.sync.subscribeRepos` over WebSockets on enabled PDS hostnames (returning `404` on other hosts, `400` on invalid `cursor` values, and `429` above 100 connections per process, 5 per client IP (the gateway's `X-Activity-Next-Client-IP` behind the PDS gateway, else the trusted proxy header), or the shared `sync` upgrade rate limit, without echoing client-offered subprotocols) while serving every other HTTP request through Next.js and answering every other upgrade with `404`. Each hostname streams only events for its served domain in `seq` order in pages capped at 100 rows and 2 MiB of payload bytes, suppresses `commit`, `sync` and `identity` events for inactive/suspended/disabled/unapproved/unconfirmed/pending-deletion repos (while still delivering `#account` events, and `#identity` for a repo whose stored status is deactivated, so a move out's switch reaches subscribers; account creation sequences `#identity`, `#account`, `#commit` and `#sync`, reactivation `#account`, `#identity` and `#sync`, and scheduling or cancelling a deletion appends `#account` (`active: false, status: 'deactivated'` or `active: true`)), handles `OutdatedCursor` (`#info`) and `FutureCursor` (error + close; a cursor equal to the newest `seq` is served, and retention never deletes the newest event, so a quiet instance does not stall a reconnecting relay), pauses sending above 1 MiB buffered until the socket drains (closing with `ConsumerTooSlow` if it does not drain within 60 s), closes readers with more than 8 MiB buffered (`ConsumerTooSlow`, terminating stalled peers after 1 s), and pings every 30 s (dropping readers that miss two pongs); a database error while streaming closes the socket with `1011`. PostgreSQL wakes readers via `LISTEN`/`NOTIFY`; SQLite polls every second. At start-up, `pds-server.js` calls `com.atproto.sync.requestCrawl` on each enabled domain's configured HTTPS `relays` (default `https://bsky.network`; set `"relays": []` to disable) with backoff retries up to an hour, and it calls them again after new events, at most once every 20 minutes per hostname and relay (the start-up call counts as the first).
- **Hosted accounts.** Settings › Other networks creates a `did:plc` account on the domain's PDS for an allowed, confirmed, approved profile that has no linked outside account, through the session-only `GET`/`POST`/`PATCH`/`DELETE /api/v1/bluesky/hosted` (create with a handle, turn off and on, change the handle, set or remove a recovery key, delete with the handle typed back). The genesis and update operations are signed with the instance rotation key `ACTIVITIES_BLUESKY_PDS_ROTATION_KEY` (creating is refused without it) and submitted to the PLC directory (`ACTIVITIES_BLUESKY_PLC_DIRECTORY_URL`, default `https://plc.directory`); every update chains on the directory's last operation, so a change the owner made with their recovery key is kept, and is refused once that operation no longer lists the server's rotation key. The offered handles are `<username>.<PDS hostname>` (offered only for a username of one DNS label, and left out when it is not a valid handle, names a served domain or another PDS hostname, or its first label is a name Bluesky's PDS reserves, `lib/services/pds/reservedHandles.ts`) and, for a profile that could claim its served domain for a linked account (an active admin's on that domain), the bare served domain itself, plus any served domain whose `blueskyBareHandleActorId` (Admin › Served domains › Bluesky handle) names this profile, unless another admin's claim or another live hosted account holds it or it is at or below a PDS hostname (atproto-did never answers such a bare domain); the account's current handle, or the one a pending account was started with, stays on offer when only the reserved-name, one-label or PDS-hostname rule would leave it out. A domain that names a holder makes that admin's profile, on any served domain, its only eligible holder (a linked claim on the domain by one of its own admins stops answering too, and a named holder on another domain takes it as a hosted handle only), and its own admins give way until the holder is cleared or its profile is gone; a custom handle must already resolve to the DID, a reserved name below any configured PDS hostname (enabled or not) is refused for a new or changed handle whatever owns it, a served domain included (`HandleNotAllowed`, "That name is reserved"), while an account that already holds one keeps it (answered wherever a `<username>.<PDS hostname>` is: below an enabled PDS hostname, and not a served domain), any other name at or below a PDS hostname but the account's own `<username>.<PDS hostname>` is refused for a change (`HandleNotAllowed`: atproto-did could never verify it), and a handle another live account holds is refused (`409`; a unique index on live handles backs this). One create per profile runs at a time. Before the genesis operation is submitted, its DID, handle, encrypted signing key and signed operation are kept as a pending account (`pds_pending_accounts`), which reserves the handle against other creates and linked claims; a directory timeout or a local failure after the directory accepted it leaves it in place, and the next create resumes the same DID (the card then offers only that handle), resubmitting only when the directory does not have it; a 4xx refusal drops it. `/.well-known/atproto-did` answers a `<username>.<PDS hostname>` host with the DID of the live hosted account whose handle it is while that account's effective status is active, and 404 otherwise, by the rule `resolveHandle` shares (`getHostedHandleAnswer` in `lib/services/pds/host.ts`); every answer carries `Access-Control-Allow-Origin: *` and `OPTIONS` answers the CORS preflight (`204`), as the PDS's XRPC does. A served domain is decided by the live hosted account holding it while that account's profile may still hold the domain (checked on every request, the rule a linked account's claim follows): its DID while active, 404 otherwise, never a coexisting claim; a holder that lost eligibility (demoted, suspended, disabled) is passed over, and so is every hosted account while the served-domain snapshot is not fresh and the request's own host is not the served one (an untrusted `Host` falls back to the primary host), and then a linked account's claim answers. Any other host at or below a configured PDS hostname, the PDS hostname itself included, answers 404 without looking for a linked claim. A linked account cannot claim a host an eligible hosted account holds; while an ineligible one still holds it, the bare domain is not offered for hosting but the claim is open. Setting or removing a recovery key needs the account's current password (403 without it) and emails the owner. `POST /api/v1/bluesky/hosted/spaces-key` reviews (`step: review`) and, with the current password, publishes (`step: publish`) the Spaces key of an account in `spaces.allowDids` (see [setup](setup.md#publishing-an-accounts-spaces-key)); every other update except a move refuses to drop or change a published one. Handle, recovery-key and Spaces-key updates of an account, and its moves, wait for each other. Per profile, creating and starting a move are limited to 3 a day and handle and recovery-key changes to 10 a day each (`429`); per hosted account, publishing the Spaces key to 5 and reviewing it to 50. A profile the server stops offering accounts to can still turn its account off, move it out (while the domain's PDS is on) or delete it. Moderation (suspend, disable for every profile of the account, deletion) sends `#account` events, scheduling or cancelling a deletion appends `#account` (`active: false, status: 'deactivated'` or `active: true`, the latter only when nothing else holds the repo off), and lifting a block announces the account active only when nothing else holds it off. Creating an account sequences `#identity`, `#account`, `#commit` and `#sync`, and turning it back on `#account`, `#identity` and `#sync`. Deleting removes the content and preferences and keeps the `pds_repos` row as a tombstone carrying the `#account` deleted event (a moved copy's deletion emits no `#account` event, since its DID now lives elsewhere), which retention removes after the 7-day event window (the newest event overall is always kept, so a relay reconnecting at that cursor is not stalled); the DID stays registered at the directory. The owner can move the account out to another PDS through the session-only `GET`/`POST`/`DELETE /api/v1/bluesky/hosted/move`: `start` (403 without the profile's current password) creates an account on the destination (its password is sent once to `com.atproto.server.createAccount` and never stored or logged), `repo`, `blobs` (batched, cursor-driven) and `preferences` copy the data, and `finish` asks for the profile's current password (403 without it) and chains a PLC update that takes the directory's last operation's rotation keys except this server's, in their order, then the destination's recommended keys (deduped, at most five), takes the destination's signing key, its `atproto_kem` key when it recommends one (a P-256 `did:key`, else the move is refused before the PLC update), PDS endpoint and handle, and drops this server's rotation key; `DELETE` cancels before the switch. The destination must answer `describeServer` with the `did:web` of the host the owner typed, or the move is refused before any token is signed. Every request to the destination goes through `safeRemoteFetch` to the https origin the owner gave, without redirects. After the switch the copy here emits `#identity` and `#account` `active: false`, clears its local handle so a bare-domain handle is free, cannot be turned back on, and can be deleted; the moved account can be linked again as an outside account.
- **Signing in from Bluesky apps.** While the domain's "Sign in from Bluesky apps" switch is on (Admin › Served domains › Bluesky hosting, else `clientSignIn` in `ACTIVITIES_BLUESKY_PDS`, read from the domain's row on every call), the owner of an active hosted account creates app passwords in Settings › Other networks (`GET`/`POST`/`DELETE /api/v1/bluesky/hosted/app-passwords`, session-guarded with the same-origin check; creating one needs the current site password, or for a profile without one a web sign-in from the last 10 minutes; the answer is `Cache-Control: no-store`; revoking needs no confirmation) and signs in to the Bluesky app with the PDS address, the handle and that app password. The PDS answers `com.atproto.server.createSession` (a handle or DID on this PDS domain only, no email; before the body is read, 30 per 5 minutes per client IP (behind the PDS gateway the `X-Activity-Next-Client-IP` it passes, else the trusted proxy header; IPv6 by its /64), or without one a shared 600 per 5 minutes per domain; then, keyed on the account the identifier names (its DID, so a handle and its DID share one budget) or the identifier as typed when it names none, and scoped to the client IP when there is a trusted one, 30 attempts per 5 minutes and 10 failures per 15 minutes, with a ceiling of 100 failures per 15 minutes per account from every client together; an attempt that passes these and will hash (a well-formed app password) also spends the domain's bcrypt budget, 3,000 per 5 minutes, so malformed or refused requests cannot use it up; all of it is checked before any bcrypt; an unknown identifier, another domain's account and a wrong password get the same `401 AuthenticationRequired` and cost one bcrypt each (normally; the database work differs); only after the password checks out may it answer for the account's state: a turned-off, deleting, unconfirmed or unapproved account signs in with `active: false, status: "deactivated"`, and a suspended or disabled one with `active: false, status: "takendown"` only when the body sends `allowTakendown: true` (the official app always does; otherwise `401 AccountTakedown`), to a status-only session (`com.atproto.takendown` and `com.atproto.refreshTakendown` scopes): its access token answers `getSession` and nothing else (elsewhere `401 AccountTakedown` while the account is taken down, so the app refreshes, and `getRecord` with a token its usual `401 AuthenticationRequired`; once the account is no longer taken down `400 ExpiredToken` everywhere, `getSession` included, so the app refreshes, is refused and signs in again; an expired one is `400 ExpiredToken` too), its refresh token gets another status-only pair from `refreshSession` while the account stays taken down and `400 InvalidToken` after (the app signs in again), and `deleteSession` ends it, so the app shows its own Deactivated or Takendown screen; the reference PDS lets only the account password sign a taken-down account in, and this server has app passwords only), `refreshSession` and `getSession` (an expired access token is `400 ExpiredToken`, so apps refresh), each with `did`, `handle`, `didDoc`, the account's `email` (`emailConfirmed` false while the owner's account waits on its confirmation code) and `active: true`, or for an inactive account `active: false` and the same `status` (a deactivated account's session refreshes to a normal pair, and a taken-down account's session, whichever way it signed in, refreshes only to a status-only pair, since the official app drops a session whose refresh is refused), and `deleteSession`, which answers an empty object. `listAppPasswords`, `revokeAppPassword` and `createAppPassword` answer `403 Forbidden`: an app password never manages app passwords. With the switch off, or the domain not served (an `on` row or an environment pin), every method but the public reads answers `501`; a save in Admin that turns the switch off also ends every app session on the domain in the same transaction (app passwords stay, and Settings still lists them for revoking, without the create form). Creating an app password and signing in also need the hosting policy to still allow the profile on the repo's own domain (the gate other hosted management writes pass); after a correct password, `createSession` answers `AccountDeactivated` otherwise. An app password is 16 random base32 characters shown once as `xxxx-xxxx-xxxx-xxxx`, stored as its first 4 characters and a bcrypt hash, so a sign-in compares bcrypt only against the account's passwords with that prefix (normally one; at most 25 per account, names unique per account); the site password is never accepted. A session is a 120-minute HS256 access token and a 90-day single-use refresh token signed with `ACTIVITIES_BLUESKY_PDS_SESSION_KEYS` (app sign-in is unavailable without it); the refresh expiry is renewed on each refresh, as the reference PDS does. Each app password keeps at most 100 sessions, dropping the oldest. Every access check (`requirePdsAccessAuth` in `lib/services/pds/bearerAuth.ts`, which later authenticated methods reuse) re-reads the session, its app password and the account, so a suspended, disabled, unapproved, unconfirmed, deleting, turned-off or moved account, or a domain whose PDS is off, gets no access: only `getSession` and `refreshSession` answer an inactive account's status, and every other call from its session is refused with `401 AccountTakedown` or `AccountDeactivated`. Every replaced refresh token, of any generation, still gets a new access token and the refresh token that replaced it (the same token id each time, re-signed) for 2 hours from its replacement, so a second tab is not signed out (each replaced token is kept in `pds_session_refresh_tokens`, at most the 32 newest per session); after that it answers `400 ExpiredToken` and the session goes on with its newest token, as on Bluesky's PDS. Revoking an app password ends its sessions; turning the account off in Settings and moderation suspend or disable end every session (app passwords stay), so for those the app signs out and its next sign-in shows the status, while a session that outlives a status change (scheduled deletion, unconfirmed, unapproved, or one signed in while inactive) gets the status from `getSession` and `refreshSession`; moving out, deleting the account and deleting the profile remove sessions and app passwords; expired sessions are pruned by the retention sweep.
- **OAuth sign-in.** With the domain's `oauth` flag on (off by default, and only while the "Sign in from Bluesky apps" switch is on and `ACTIVITIES_BLUESKY_PDS_SESSION_KEYS` is set), the PDS is an atproto OAuth authorization server: `/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource` describe it, `POST /api/atproto-oauth/par`, `/token` and `/revoke` and `GET /api/atproto-oauth/authorize` run the flow (PAR, PKCE S256, DPoP, client metadata documents), and XRPC accepts `Authorization: DPoP` access tokens: `transition:generic` gives app-password-level access (an `atproto`-only token reads only its own session and account status, and what is public), and direct messages need `transition:chat.bsky` on top of it. Granular permissions (`repo:`, `rpc:`, `blob:`, `account:`, `identity:`) are accepted too, and every XRPC call checks them in one place (`lib/services/pds/oauth/scopes.ts`, applied by `requirePdsAccessAuth` or, for writes, uploads and proxied calls, by the handler once it knows the collection, type or audience): record writes need their collection and action, uploads their file type, `getPreferences`/`putPreferences` their `rpc:` method on the AppView, proxied calls their method and the service they name, `getServiceAuth` the method as it is signed and the audience as asked (an OAuth app's token keeps that audience's `#fragment`, except a token for this PDS's own `uploadBlob`), and `getSession` shows the email only with `account:email` or `transition:email`. Handle, email, password, deactivation, migration and deletion stay on the website whatever an app asks for. A permission set (`include:`, at most 10, and at most 4096 characters of permissions in all once expanded) is loaded from its NSID authority (`_lexicon` DNS TXT, then the `com.atproto.lexicon.schema` record verified against that repo's signed commit, through the outbound guards; `lib/services/pds/oauth/permissionSets.ts`), read once at PAR, which stores the permissions it expands to; the sign-in screen shows those, the approval records them (not the set's name, so a set that grows later asks again) and the session gets them; only permissions under the set's own authority count. `space:` permissions (atproto Spaces, a preview) are refused at PAR unless the domain's `spaces.enabled` flag is on; with it on, PAR accepts any value `SpacePermission` reads, for the account's own spaces (no `authority`, or `self`), another account's (`authority=<did>`, at most 512 characters) or anyone's (`authority=*`), naming at most 10 authorities and 10 types (past that the app's own request is `invalid_scope` and a permission set's extra ones are left out), gives a bare `space:<type>` the collections its type's lexicon (`"type": "space"`, loaded and verified like a permission set; one that can't be loaded is `invalid_scope`) declares, and stores the type's `title` for the screen, which shows each space line with the title and the NSID under it in small muted text (the NSID alone when there is no title). Another account's spaces are "spaces run by" its handle, or its DID when the handle cannot be checked both ways in 4 seconds within the account's lookup budget (`lib/services/pds/oauth/spaceAuthorities.ts`), a permission that reaches other members' records (`action=read`) gets a line of its own, in the account's own spaces too, and so does one that can set who gets into those (`manage=create` or `update`). The code exchange resolves `authority=self` to the account's DID and drops every `space:` permission when the switch is off or the DID is not in `spaces.allowDids` (refreshes drop them too once that changes); `transition:generic` grants no space access. Of an account's sessions, only an OAuth one of a listed DID with the matching `space:` permission reaches the Spaces methods (an app password is `400 InvalidToken` "Bad token scope", an unlisted DID `403 InsufficientScope`; `lib/services/pds/spaces/auth.ts`), and only on a domain with `spaces.enabled`, `oauth` and the client sign-in switch all on (otherwise `501`). The authorize endpoint sends the browser to the sign-in screen at `/oauth/bluesky` on the served domain (signed out, through `/auth/signin` and back), which reads the request (`GET /api/v1/bluesky/hosted/oauth/request`) and shows the app's name and address with a letter tile (never its `logo_uri`), the signed-in account's active hosted accounts on that domain (a pick list when there are several; `login_hint` narrows it), and the scopes in plain words (`lib/utils/blueskyOAuthScopes.ts`); Allow and Deny answer `POST /api/v1/bluesky/hosted/oauth/consent` (allow names the account; deny needs none, so someone with no hosted account here can go back to the app) and the browser follows the returned redirect. A client asking only for permissions it was already granted, each word for word (so a `space:` permission with another authority or action asks again, and so does one approved before the screen said that own spaces can have members), is approved without the screen, except a loopback or public native client or a request whose `prompt` includes `consent`, `login` or `select_account`. The screen and the API only answer a request on the served domain it was made for, and the app's `client_name` is shown cleaned of control and direction-changing characters and capped at 64 characters (`lib/services/pds/oauth/clientName.ts`). Settings › Other networks lists the approved apps in the hosted account card (`GET /api/v1/bluesky/hosted/oauth/apps`, one row per app, the newest 50 named from their metadata and the rest by address); Sign out (`DELETE` with `clientId`) ends that app's sessions on every device, its answered requests and its approval in one transaction, so it must ask again, and a code exchange makes its session only while the approval still stands. With the flag off every endpoint answers `404` or `501` and OAuth tokens are refused.
- **atproto Spaces (preview).** With the switches above, the PDS serves the account's own spaces, and its own records in the spaces of other authorities (`lib/services/pds/spaces/`): `createSpace`, `updateSpace`, `deleteSpace`, `getSpace`, `listSpaces`, `createRecord`, `putRecord`, `deleteRecord`, `applyWrites`, `clearRecords`, `getRecord`, `listRecords`, `getLatestCommit`, `getRepo` (a STAR archive), `listRepoOps`, `getBlob`, `listBlobs`, `getDelegationToken`, `authorizeSpaceSync`, `listWriters`, `removeWriter`, `notifyRepoUpdate` and `notifyCredentialsRevoked` under `com.atproto.space.*`, and `putMembers`, `removeMembers` and `listMembers` under `com.atproto.memberspace.*`, with the 0.7.2 lexicon shapes and the reference PDS's error names (a malformed `space` is `400 InvalidRequest`, the answer of the reference's schema check; `yarn test:interop` compares the methods with the reference PDS, see [Running the atproto Spaces interop suite](setup.md#running-the-atproto-spaces-interop-suite)). A space's policy says who gets in (`lib/services/pds/spaces/policy.ts`, one function for each of reading and writing, asked by every path): `com.atproto.personalspace.policy` is the authority alone, `com.atproto.memberspace.policy` a list of up to 1,000 members (`400 TooManyMembers`), each with `read` and `write`, and `com.atproto.managedspace.policy` leaves it to an outside app (`managingApp`, a `did#serviceId` reference, else `400 InvalidRequest`). The authority always gets in; `publicRead` lets anyone read, and `publicWrite` lets anyone write whom the list does not name, so a member without `write` stays out; `allowedApps` (at most 100) names the only apps a credential is given to, the authority's own apps included. In a managed space the app is asked with `com.atproto.managedspace.checkAccess` (`lib/services/pds/spaces/managedApp.ts`) each time an account but the authority asks for a credential or is said to have written, with service auth signed by the authority's key (`aud` the reference itself), at the https origin its DID document gives, within 10 seconds for the lookup and the call. Only a `2xx` JSON answer with a boolean `read` and a boolean `write` counts, and it is never kept (the origin is, for 10 minutes or until nothing answers there); anything else is `502 UpstreamFailure`, which withdraws no registration and removes no writer, and so is a write while the authority is turned off or taken down, with nobody asked. No lock or transaction is held during the call, and the answer counts only if the space still names that app when it is used, with the space's row held; if not, the policy as it is then decides (three questions at most). A refusal is a member's: `SpaceNotFound` and the registration withdrawn, or `403 Forbidden` for a write, which removes nobody. A commit of an account hosted here never waits for the app: a job asks it afterwards, and again on the schedule of the write notices below while it does not answer. Checks are 6,000 an hour for an authority and 3,000 for a space. An account the app let in today or the day before has 1,000 and 300 of its own; all others share 2,000 and 1,000, 200 for one client address and authority, so a flood from many addresses keeps first-time accounts out. An account the app lets in is trusted like a listed member, with its own share of the space's limits, so an app that lets everybody in gives that protection up. One host is called at most 10,000 times an hour, 5,000 of them for those others (`UpstreamFailure` past that). A caller refused in a space of another type, or in none, spends the same checks, so a `429` says nothing; `UpstreamFailure`, and the time the app takes, do tell that a managed space is there, as on the reference. The member methods need the authority's session with `manage=update` (`listMembers` `read_self`) and are `400 PolicyMismatch` in a space with no list. `putMembers` spends an update's write points per member it changes (an entry that is on the list as it is changes nothing, and makes no commit where the list is published). What only takes access away spends a budget of its own instead, 2,000 an hour, so it still works when the write points are gone: `removeMembers` and a `putMembers` that gives nobody more than they have (1 per member changed, 1 at least), `removeWriter`, and an `updateSpace` that ends `publicRead` or `publicWrite`, narrows `allowedApps` or makes the space personal, and neither lets anyone or any app in nor publishes more (at an update's price), and `deleteSpace` (1). Two spellings of one `did:web` with a port share a record key, so the second is `400 InvalidRequest`. `updateSpace` to another type discards the list for good. With `publishPolicy` (a managed space has it too) and `publishMembers` the server keeps the policy and the members as records in the authority's own repo (`com.atproto.space.policy`, `com.atproto.memberspace.member`), in the commit that changes them; nobody writes those collections directly, `clearRecords` leaves them, and turning the list on or off spends a write point per member (nothing when they do not cover it). Each call checks its `space:` permission (`manage` for the space itself, `action` and `collection` per record write, `read_self` for reads; `putRecord` asks for create or update by whether the record exists, after first refusing a session that holds neither on its collection, `clearRecords` refuses a session with no delete grant in the space and `applyWrites` (even an empty batch) one with no write grant there, both before looking the space up, so none of them tells a session without the grant whether the space exists; `listSpaces` takes its filters as the target, so an unfiltered listing needs a wildcard grant). `repo` must be the session's DID: another one is `403 Forbidden` on a write and `400 RepoNotFound` on a read; another authority's space is managed there alone (`NotAuthorized`). The first commit into one creates the account's copy of it, and its KEM key if it has none; nobody asks the authority whether the space exists, a write that commits nothing leaves no copy, and a copy goes with the account, or once it has held no record for the 7 days its op log is kept (its reads then answer as for a space the account never wrote to). An account may have records in at most 1,000 such copies, 200 of them of one authority: a write that puts the first record in one more, new or emptied before, is `400 TooManySpaces`, and a copy that loses its last record frees its place. Records live only in the `pds_space_*` tables, never in the public repo, the firehose, backlinks, native copies or any public read; a blob a space record names (uploaded with `com.atproto.repo.uploadBlob`, then checked for type and size) is served only by `com.atproto.space.getBlob` for that space, and a space delete removes the blob files no other record names. Writes spend their own per-account budget (`pds-space-write`, the public write prices and caps: 3/2/1 points per create/update/delete, also charged to `createSpace`/`updateSpace`) and are refused while the account is turned off, taken down or moving out; reads of the account's own spaces still work then. A commit or record answer carries a MAC (`Atproto-Space-Commit`/`-Record`, `Signature`) only when `Accept-Signature` asks for one, keyed to the account's KEM key (created with its first space or copy of one, or by the first review of its publishing); a bad key share, or a MAC request to an account with no KEM key, is `400 InvalidSpaceMac`, and every answer of those methods, an error included, varies on `Accept-Signature`. `listRepoOps` never returns ops past the commit it returns, an empty `cursor` is no cursor, and `getBlob` takes its CID in base32, base58btc or base36 (any other spelling is `400 InvalidRequest`). Every answer of a served method, a refusal included, is `Cache-Control: private, no-store`, and the op log is kept 7 days. Another server reads a repo's copy of a space with a **space credential** (`Authorization: Atproto-Space-Credential`, a JWT the space's authority signs, bound to the reader's key, plus `Atproto-Space-Audience` and the reader's `Signature` over both headers; `lib/services/pds/spaces/credentialAuth.ts`), on `listWriters` (below) and the seven repo reads only (`getRecord`, `listRecords`, `getLatestCommit`, `getRepo`, `listRepoOps`, `getBlob`, `listBlobs`) and with the reference PDS's error names: `BadSpaceSignature`, `BadSpaceAudience` (signed for another repo), `400 InvalidCredential` (another space), the `BadJwt…` names, `JwtExpired` and `CredentialRevoked`. The repo must be hosted on the domain, in `spaces.allowDids` and active; one outside the list answers exactly as one that is not here (`400 RepoNotFound`), before any lookup, and an active repo that does not hold the space gives each method's own missing answer. Such a read must ask for a MAC where the method can answer with one (`400 InvalidSpaceMac` otherwise; this never creates a KEM key, and a repo that holds no copy of the space answers so before the MAC request is looked at) and spends the public sync reads' budget of its client address. The authority's `#atproto` key (`lib/services/pds/spaces/didKeys.ts`) comes from the repo row when it is hosted here, else from the PLC directory or its `did:web` document: remembered for 10 minutes (a missing one for one), read again once for a signature it does not match, kept for up to an hour after it was last read while the directory or host fails (and asked for again each minute) or no lookup is left, but replaced by any answer that names another key or none, and never asked for a DID over 512 characters. Lookups are counted, with the client metadata below, at 300 per 5 minutes for each client address (1,500 shared by callers without one), 1,500 for each account asked about and 300 for each host asked, 60 of them for one client address (the PLC directory, which is configured, has no such cap). Once an account's or a host's are gone, whoever's key was read within the hour is still served, by each server process that read it, and every other call, a bad signature included, is the same `429`, as is every call of an address that spent its own and needs a key read; the answer reports the numbers of the caller's own budgets only. `notifyCredentialsRevoked` takes an authority's word that up to 100 credentials of its own space are revoked: the caller's service auth (`lib/services/pds/spaces/serviceAuth.ts`) must be the authority's, for this method, and good for one call (`JwtReplayed` after that; the reference takes one again until it expires) and at most an hour; its `aud` must be a listed account hosted here, turned off or not (`403 Forbidden` otherwise, listed or not alike); and each authority has 1,500 calls an hour and 10,000 a day. A revoked credential is kept, as a digest, for two hours, twice what a credential can live; one about another authority's space is kept even while the account holds no copy of it, since a first write may come before the credential ends; those spend a budget of the account's too (300 an hour, at most 60 of them from one authority), a space hosted here whose list names the account does not spend it, and one about an own space that never existed stores nothing and answers the same. The PDS is also the **host** of its listed accounts' spaces (`lib/services/pds/spaces/hosting.ts`). `getDelegationToken` gives an app whose session may read the space (`read`, on the space's authority; not `read_self`) a 60-second token, for a space on any server; it is refused while the account is turned off or taken down, but not while it moves out. A sync service trades that token at the authority's `authorizeSpaceSync`, which takes no session, for a credential that lives 10 minutes and is bound to its P-256 `credentialKey`. The token must be signed by the account it names, for this space and this server, live at most 5 minutes, and works once (`InvalidDelegationToken` otherwise). An account the policy refuses, or no token where the policy asks for an account, is `SpaceNotFound` whether or not the space exists: the issuer's key is looked up either way. So is an account hosted here that is not in `spaces.allowDids`, member or not. A space whose authority is not hosted here or not listed is `SpaceNotFound` before any lookup. A deleted space is `SpaceDeleted` to anyone, and a caller can tell a listed account from any other by sending a token that is not valid (`InvalidDelegationToken` against `SpaceNotFound`). `clientAttestation` proves the app (`lib/services/pds/spaces/clientAttestation.ts`): a JWT its https client id issues about itself for `<authority>#atproto_pds`, signed (ES256 or ES256K) by a key its client metadata publishes, good for 5 minutes at most and one call (`400 InvalidClientAttestation` otherwise, whatever the policy); its keys are remembered as an authority's are, and read again for one it has not published at most once a minute. An empty `delegationToken` or `clientAttestation` counts as none. An app `allowedApps` does not name is `400 AppNotAuthorized`, told only to an account that may read. An account that loses access gets no new credential, one it had ends within 10 minutes, and its next refused request withdraws the registration it had made. `notify` (`endpoint` up to 2,048 bytes, `token` up to 512) registers the service for the space's updates until its credential expires. Only the endpoint's origin is stored and called (its path is not used), so one origin and token is one registration; it must be https on a public host name and the default port. One that is new, or whose time has passed, is confirmed first: this server posts `com.atproto.space.confirmRegistration` with a random challenge to the origin, which must echo it with a `200`, or the answer is `RegistrationNotConfirmed` and nothing is stored. A space has at most 200 registrations that have not expired, 20 of them kept for the authority itself, and 50 of the others' at one address (`400 TooManyRegistrations`, ours alone, before any call). Renewing one before it expires makes no call and starts its delivery state afresh, so a service should renew in time: every late renewal is confirmed again and spends a confirmation. Every check that needs no call comes first, and the budgets are 1,000 calls per 5 minutes for a client address (5,000 shared by callers without one), 300 authorised calls per 5 minutes for a space, and 60 confirmations an hour for an authority, 20 of them for one space, and 300 for an endpoint's host. All callers but the authority share only a part of these (240 calls, 40 confirmations an hour for the authority, 15 for one space and 10 for one space and host), and each member a part of that (60 calls, 5 confirmations and 25 registrations or renewals in 10 minutes); everyone who is no member counts as one. Delegation tokens have 300 per 5 minutes for an account. What an account's own sessions read (every method for a session that changes nothing, whichever repo or space it names) has 3,000 calls per 5 minutes for the account. After each commit the space's authority hears of it. When this server hosts the authority too, the same transaction asks the space's policy whether the account is a **writer** (the commit stands either way; a managed space's app is asked by a job) and records it with the repo's `rev` and data hash and a new `spaceRev`: a TID that only grows, computed while the space's row is locked. When another server does, one queued job (`lib/services/pds/spaces/notify.ts`) tells it with `com.atproto.space.notifyRepoUpdate`: the job holds only the row id, the account's DID and the time of the commit, reads the current `rev` and data hash when it runs, finds the authority's `#atproto_pds` address (a public https one only) and posts with service auth signed by the account's key for `<authority>#atproto_pds`. A failure, a `408`, a `429` or a `5xx` is tried again after 1 minute, 10 minutes and then every hour until 24 hours after the commit; any other `4xx` ends it, and so does a newer commit, whose own job says the same and more. With no queue configured the first try runs inside the write request (up to 10 seconds, after the address lookup) and the later ones are dropped; the standalone CommonJS queue worker drops the notice. An account may send 1,500 an hour and 10,000 a day. An authority hosted here but not in `spaces.allowDids` hears nothing, nor does one whose DID can have no public address. `notifyRepoUpdate` is also taken from other servers, for a space of a listed account hosted here, turned off or not: the caller's service auth must be the writer's own, for the authority's DID with or without `#atproto_pds`, `data` must be 32 bytes, and each writer has the same 1,500 an hour and 10,000 a day. An authority that is not here or not listed is `SpaceNotFound` before any key lookup, a `repoRev` over 5 minutes ahead is `FutureRev`, and a writer the policy refuses is `403 Forbidden`, whether or not the space exists, with its key looked up either way. Under `publicWrite` the writers the list does not name share 300 notices an hour for a space, and a new one, or one that was removed, is `400 TooManyWriters` past 2,000 writers, as is any new one but the authority in a managed space. `listSpaces` and `authorizeSpaceSync` return the newest `spaceRev`, and `listWriters` (a space credential, signed for the authority) lists the writers changed after its `cursor`, which is a `spaceRev`; anything else is `400 InvalidCursor`. `removeWriter` (a session with `manage=update`) leaves an entry with only a `spaceRev`; the next write puts the writer back. A member that loses `write`, or its place in the list, is removed the same way in the same transaction (a policy change removes nobody, as on the reference, but takes no more of their writes). A space has no `spaceRev` until its first commit. Every new `spaceRev`, whoever's write or removal made it, is one queued job (`lib/services/pds/spaces/syncers.ts`) that sends `com.atproto.space.notifySpaceUpdate` to each live registration once, best effort: `#repoWrite` or `#repoRemoved` with the `prevSpaceRev`, so a service that missed one sees the gap and asks `listWriters`. A job whose writer has a newer change sends nothing, as the newer one's job says more, and so does one that runs while the authority is turned off, taken down or not listed. The first update after a registration expired sends it `#registrationExpired` instead, and a space delete sends every registration `#spaceDeleted`; these two are tried again after 1 minute, 10 minutes, 1 hour, 6 hours and then every 12 hours for 72 hours, and any `4xx` but `408` and `429` drops the registration (a notice whose first job the queue does not take is logged, and the maintenance sweep queues it again after an hour). Calls go 50 at a time with 10 seconds each, a host's second only after every host's first, follow no redirect, and spend 10,000 an hour per endpoint host, 10,000 per authority, 4,000 per space and 2,000 per authority and host. The updates of all writers but the authority, and the expiry notices, may use three quarters of the last three (7,500, 3,000 and 1,500), and each member, all strangers together, and the expiry notices no more than half of that, for at most 1,500, 600 and 500 updates, each counted once however many hosts and registrations it goes to; the authority's own writes, the removals it makes and a deletion are held to no share. Past a budget an update is skipped and a notice waits. Jobs hold row ids, revs and times only, and logs no endpoint, token or space. With no queue configured the calls run inside the write request (up to 40 seconds for 200 slow services) and a notice is tried once; the standalone CommonJS queue worker drops them. Export and import still answer `501`, and so do `notifySpaceUpdate`, which only a sync service takes, and `checkAccess`, which only a managing app does.
- **Browsing from Bluesky apps.** Every method below but `com.atproto.identity.resolveHandle` needs the domain's switch (with it off each answers `501`), and every one but that and the account-administration refusals needs a live access token, checked by `requirePdsAccessAuth`. `app.bsky.actor.getPreferences` and `putPreferences` are served from `pds_preferences`: at most 200 items, each an object with a string `$type` in the `app.bsky` namespace (as the reference PDS, anything else is `400 InvalidRequest` "Some preferences are not in the app.bsky namespace"), 256 KiB serialized, else `400 InvalidRequest`; `putPreferences` answers an empty `200` and replaces only the stored `app.bsky.*` items, keeping every other stored item. Every session is an app password, so `app.bsky.actor.defs#personalDetailsPref` is never shown and the stored one is kept; `putPreferences` with one answers `400 InvalidRequest` "Do not have authorization to set preferences: app.bsky.actor.defs#personalDetailsPref" and stores nothing, as the reference PDS answers an app password; a session whose app password does not allow direct messages never sees the stored `chat.bsky.*` items either. When the owning account has a private birth date (set in Account › Email & name), `getPreferences` appends the computed `app.bsky.actor.defs#declaredAgePref` (`isOverAge13`/`isOverAge16`/`isOverAge18`: whole years since the date, one fewer until the birthday has come this year) and never the date itself; `putPreferences` never stores a submitted one, and a stored one is never returned. The read, merge and write run under the account's lock. `com.atproto.identity.resolveHandle` is a public read, as on the reference PDS: it needs no token and spends the per-address public-read limit (`429` with `Retry-After`) before anything else. It answers by the one rule `/.well-known/atproto-did` follows too (`getHostedHandleAnswer` in `lib/services/pds/host.ts`, names compared lower-cased): the DID of the live hosted repo holding the handle while its effective status is active, whether or not its domain's PDS is on, for a `<name>.<PDS hostname>` handle only as that endpoint parses it, a bare served domain only while its holder may hold it (every name gets that check while the served-domain snapshot is not fresh), and a custom domain always. A name this server speaks for but answers nothing, any other name at or below a configured PDS hostname (enabled or not) or a served domain whose eligible holder is not active, is `400 HandleNotFound` "Unable to resolve handle" and is never asked elsewhere. Every other handle, a served domain no hosted account here may hold (a linked outside account may hold it through the web app's atproto-did) and a custom domain whose repo is not active included, goes to the AppView (no service auth: it is public; none of the app's `x-atproto-*` or `x-bsky-topics` headers), spending the account budget below when the caller sends a live access token (any other token is ignored) and otherwise its own per-address budget, `300` per 5 minutes (a shared `1,500` without a trusted client address); either answers `429` with `Retry-After` once spent. `com.atproto.server.getServiceAuth` issues a token only for the AppView, the moderation service, the video service, or (privileged app passwords only) the chat service (`ACTIVITIES_BLUESKY_*_DID`), plus this PDS's own `did:web:<PDS hostname>` for `com.atproto.repo.uploadBlob` only (the app hands it to the video service, which calls back `uploadBlob` with it; see below). It always needs `lxm`, compared with its authority lower-cased, and never issues one for `com.atproto.server.*`, `identity.*`, `admin.*` or `temp.*`; a token lasts at most 60 seconds (`exp`, floored to whole seconds, beyond that is `400 BadExpiration`), or an hour for `uploadBlob` to the video service or this PDS. `com.atproto.server.checkAccountStatus` answers the local repo's head and counts. Account administration (`com.atproto.server.createAccount`, `deleteAccount`, `requestAccountDelete`, `updateEmail`, `requestEmailUpdate`, `requestEmailConfirmation`, `confirmEmail`, `requestPasswordReset`, `resetPassword`, `deactivateAccount`, `activateAccount`, and `com.atproto.identity.updateHandle`, `requestPlcOperationSignature`, `signPlcOperation`, `submitPlcOperation`, `getRecommendedDidCredentials`) answers `403 Forbidden` pointing to Settings › Other networks and needs no token. Only these calls are forwarded (`lib/services/pds/serviceProxy.ts`), each to one configured service unless the app names another below: `app.bsky.*` (but the two preference methods) to the AppView, `chat.bsky.*` to the chat service only for an app password that allows direct messages (the live app password's setting, not the token; otherwise `400 InvalidToken`), `com.atproto.moderation.createReport` and the app's moderation inbox `tools.ozone.inbox.*` to the moderation service (every other `tools.ozone.*` method answers `501`), and `com.atproto.repo.getRecord` to the AppView when the caller sends a valid access token and the `repo` is not hosted here (a repo hosted here, on any domain and in any state, and every anonymous read keep the local answer; with a bearer token the token is checked before the repo is looked up, and any refused token but an expired one gets the same `401 AuthenticationRequired`). `listRecords` and `describeRepo` always answer locally. Every other `com.atproto.*` method answers `501 MethodNotImplemented`: the methods this server has no answer for, among them `com.atproto.repo.importRepo` and `listMissingBlobs`, `com.atproto.server.getAccountInviteCodes`, `createInviteCode` and `reserveSigningKey`, `com.atproto.identity.resolveIdentity`, `resolveDid` and `refreshIdentity`, `com.atproto.label.queryLabels`, `com.atproto.sync.requestCrawl` and `notifyOfUpdate`, and all of `com.atproto.admin.*` and `com.atproto.temp.*`. An `atproto-proxy` header may name the target's configured `did#service` (`#bsky_appview`, `#bsky_chat`, `#atproto_labeler`); the AppView's DID with `#bsky_notif` for `registerPush` and `unregisterPush`, which go to the AppView and must still name its DID as `serviceDid`; or an outside service for five methods, each by its own HTTP method only: any labeler as `<did>#atproto_labeler` for `com.atproto.moderation.createReport` and, to read a report or an actioned subject back from the labeler that handled it and appeal there, `tools.ozone.inbox.getReport`, `getActionedSubject` and `appealActionedSubject`; and any feed generator as `<did>#bsky_fg` for `app.bsky.feed.sendInteractions`. Any other value is `400 InvalidRequest`. An outside service's address is read from its DID document (`lib/services/pds/outsideService.ts`: the PLC directory for a `did:plc`, the host's own `/.well-known/did.json` for a `did:web` that is a public host name with no port or path; a document of at most 64 KiB, read within 15 seconds from the directory or 5 from a host), must be an https origin on a public host name and the default port with no path, query, fragment or credentials, and is kept for 10 minutes (a failed lookup for one) for the account that looked it up only, so no answer tells one account which services another uses; an account gets 60 lookups per 5 minutes (`429` past that; a remembered address costs none). A document that cannot be read or lacks the service, an address of another kind, and an address this server cannot call (one `safeRemoteFetch` refuses or a name that does not resolve, with one answer for both) are `400 InvalidRequest` with nothing sent to the service. Each forwarded call carries a fresh 60-second service-auth token (`iss` the account, `aud` the service DID, `lxm` the method, signed by the repo's key), goes through `safeRemoteFetch` without redirects (15-second timeout, 5 MiB answer cap and 2 MiB POST body; for an outside service 5 seconds and 256 KiB each way, with its name resolved by a resolver that reads neither the hosts file nor the search domains; a larger POST body is `413`), forwards `Accept`, `Accept-Language`, `Content-Type` and `atproto-accept-labelers` plus, to the configured services only, the app's own `x-atproto-*` headers and `x-bsky-topics` (an outside labeler or feed generator gets none of them), and passes back the status (turning only an upstream `500` or a transport failure into `502`, while `503` and other 200–599 statuses pass through), the body (none for a `204`, `205` or `304`), `Retry-After` (also from outside services) and JSON `Content-Type` values including `+json` (other body types become `application/octet-stream` with `nosniff` and a sandbox CSP), plus, from the configured services only, `Content-Language`, `atproto-content-labelers` (exposed to CORS alongside `retry-after` and `ratelimit-*`) and `atproto-repo-rev`. Statuses outside 200–599 and an outside service's `401`, `400 ExpiredToken` or `400` that is not JSON (the answers that make an app refresh its session with this server, or might) are `502 UpstreamFailure`. `app.bsky.feed.getFeed` is the exception to the token above: it first reads the feed's generator record (`com.atproto.repo.getRecord`) from the AppView and signs its token for the generator's DID and `app.bsky.feed.getFeedSkeleton`, as Bluesky's PDS does; it takes `GET` (and `HEAD`) only and exactly one `feed` that is an `app.bsky.feed.generator` at-URI (else `400 InvalidRequest`, or `400 UnknownFeed` for another collection or a record whose `did` is missing or not a valid DID); a JSON XRPC error from the record read passes through (a `500` as `502`), and any other answer that is not a JSON record (another status or media type, a body cut off or not JSON) is `502 UpstreamFailure`. A `401`, or a `400` naming `ExpiredToken` or without a JSON body, from the record read or from the feed is `502 UpstreamFailure`, so it never looks like this server's session expiring. For the six reads the official app uses for read-after-write (`app.bsky.actor.getProfile`, `getProfiles`, `app.bsky.feed.getTimeline`, `getAuthorFeed`, `getActorLikes`, `getPostThread`), a `200` JSON answer from the configured AppView that carries `atproto-repo-rev` is patched (`lib/services/pds/readAfterWrite.ts`) with the signed-in account's own `app.bsky.actor.profile/self` and `app.bsky.feed.post` records written after that rev (loaded from `pds_records` and `pds_blocks`, up to 10 records): `getProfile` and `getProfiles` update the account's display name, bio, pronouns, avatar, banner and pinned post; `getTimeline` and the account's own `getAuthorFeed` prepend its new posts newest-first with zero counts (and update its profile on its own items), the author feed inserting only the posts its `filter` would list (no replies, media, video, or complete self-threads); `getActorLikes` and `getPostThread` update its profile on its own posts, and `getPostThread` inserts its own replies into the thread, while a `400 NotFound` for the account's own not-yet-indexed post is answered locally as a `200` with the post, its local parent chain and the AppView's thread for the highest ancestor; images, avatars, banners and external thumbnails in patched views point at this PDS's `com.atproto.sync.getBlob` endpoint, record and record-with-media embeds resolve quoted posts/generators/lists/starter packs through the AppView (falling back to `#viewNotFound`), a quote of the account's own post written after the rev, at the version the quote names, is built locally, each patch asks the AppView at most 12 times (the same record once), gallery embeds are formatted, video embeds are omitted, and a patched answer carries `Atproto-Upstream-Lag`; `getPostThreadV2` is not patched, as on Bluesky's PDS; anything else (another service, another status, non-JSON, no `atproto-repo-rev`, or no newer profile/post writes) passes through unchanged. Forwarded calls, a signed-in `resolveHandle`'s AppView lookups, `getRecord` reads with a token, `putPreferences`, `getServiceAuth`, `checkAccountStatus` and the four record-write methods share a budget of 3,000 per 5 minutes per account (`429` with `Retry-After`), spent before the request body is read or the repo is looked up.
- **Posting from Bluesky apps.** While the switch is on, a signed-in app writes its own repo (`lib/services/pds/writeXrpc.ts`) through the same repo services the website's writes use, so the app can post (with images, video, quotes and replies), like, repost, follow, block, keep lists and starter packs, set thread and post gates and edit the profile; those records reach the firehose, but activities.next does not show them yet. `com.atproto.repo.createRecord`, `putRecord`, `deleteRecord` and `applyWrites` need a live access token and accept only the session's own repo as `repo` (its DID or handle; another account's `repo` on this domain is `401 AuthenticationRequired` and a repo not on this domain or deleted is `403 AccountNotFound`); the body is at most 2 MiB (`413`) and is checked with Zod (collection NSID, record key, at most 200 writes, `validate`, `swapRecord`, `swapCommit`). A missing `$type` is filled in from the collection, while a different `$type` is refused even when `validate: false`. Every known collection's record key is checked against its lexicon key type (TID collections require a TID, `app.bsky.actor.profile` and `chat.bsky.actor.declaration` require `self`; `validate: false` skips the check, as the reference does), and the core `app.bsky` records the official app writes (`feed.post`, `like`, `repost`, `threadgate`, `postgate`, `generator`; `graph.follow`, `block`, `list`, `listitem`, `listblock`, `starterpack`; `actor.profile`) and `chat.bsky.actor.declaration` are validated against pinned schemas (`lib/services/pds/lexicons.ts`; unknown fields and unknown union members pass; post images and gallery images up to 2,000,000 bytes, post videos up to 300,000,000 bytes though one upload stays at most 50 MiB, and link thumbnails, avatars and banners up to 1,000,000 bytes); record-validation failures are `400 InvalidRequest` naming the path. With `validate` omitted another collection is accepted as `validationStatus: "unknown"`, with `validate: true` it is `400 InvalidRequest`, and `validate: false` skips the lexicon checks and omits `validationStatus`. `swapCommit` must be the repo's head and `swapRecord` the record's current CID (`null`: the record must not exist), compared under the repo lock inside the commit, else `400 InvalidSwap`. Every blob a record names must be stored for the account with the type and size the record says, else `400 InvalidRequest` "Could not find blob: <cid>" (the website's own writes get the same check). Answers are the reference PDS's: `{ uri, cid, commit, validationStatus }` (`putRecord` of an unchanged record has no `commit`). `deleteRecord` returns `{ commit }` or `{}` for a record that is not there (unless a swap was asked), and `applyWrites` `{ commit, results }` with `#createResult`, `#updateResult` and `#deleteResult`. Every `app.bsky.feed.like`, `app.bsky.feed.repost` (valid AT-URI at `subject.uri`) and `app.bsky.graph.follow` (valid DID at `subject`) written from now on is indexed in `pds_backlinks` in the same transaction as its `pds_records` row (updates replace its rows, deletes and repo removals drop them; `app.bsky.graph.block` is not indexed or deduped). Unless `validate: false`, `createRecord` and creates in `applyWrites` check that index under the repo lock (after `swapCommit`, for the caller's own repo only) and return the existing record's `uri` and `cid` instead of writing a second one: a deduped `createRecord` writes no commit and emits no event, omitting `commit` and keeping `validationStatus`; in `applyWrites`, a deduped create returns the existing `uri`/`cid` and is left out of the commit, an all-deduped batch omits `commit`, and a second create for the same subject in one batch dedupes to the first. `putRecord` does not dedupe but keeps the index in step. Records written before `pds_backlinks` existed are not in the index (no back-fill; nothing existing is deleted), so a duplicate of one of those is still written. The website's own writes (`lib/services/pds/hostedAgent.ts`) go through the same repo functions and get the same dedupe. `com.atproto.repo.uploadBlob` takes an access token or a service-auth token the account signed for this PDS (`iss` a repo hosted on this domain, `aud` this domain's PDS `did:web`, `lxm` `uploadBlob`, `exp` in the future and at most an hour after `iat`, `iat` at most 30 seconds ahead, ES256K checked with the repo's own key without resolving any DID, and a `jti` spent once the blob is stored, so a failed upload can be retried with the same token, at most five tries per token in all; anything else is `401 InvalidToken`); each kind of token is checked only as itself. It needs `Content-Type` and stores and returns the bare media type without parameters. It stores the body unchanged (no sniffing or re-encoding), stops reading at 50 MiB (`413 BlobTooLarge`, whatever `Content-Length` says; a declared length over it is refused before reading), allows uploads running at once to declare 200 MiB together per account (a missing `Content-Length` counts as 50 MiB; `429`, checked before the hourly and daily limits), and answers `{ blob }`. A service token's free checks run first, then a per-client limit (300 per 5 minutes per client IP, the same client key sign-in uses, else a shared 30,000 per domain), then the signature, and its `jti` is spent only after the blob is stored, so a token refused earlier, or whose body read or storage failed, can be sent again. Per account, blobs may take 10 GiB in all and 1 GiB not yet used by a record (`400 BlobQuotaExceeded`; the website's own uploads count too), checked under the repo lock with the insert; a blob no record uses is never served and is deleted with its file after 24 hours by the retention sweep. Writes cost 3 (create), 2 (update) or 1 (delete) points, 5,000 an hour and 35,000 a day, and uploads 100 an hour and 500 a day, per account, checked before any work (`429` with `Retry-After`). An account that is not active gets the session methods' errors, and while a move out is stored writes and uploads are `409 MoveOutPending`; a moved account is refused at authentication like any account that is not active. A profile sync from the website replaces only the display name, bio, avatar and banner of `app.bsky.actor.profile/self`, keeping every other field the app wrote, and swaps against the CID it read.
- **The app's Bluesky features.** A hosted account has a `bluesky_accounts` row with `authType` `hosted` (written when it is created, or for an account created before it existed when Settings › Other networks loads; its handle follows a handle change, turning the account off and on keeps it, deleting the account removes it, and a cross-post default that starts off), so Home and notification sync, cross-posting, replies, likes, reposts, follows, threads and profiles work for it as for a linked account. `getBlueskyAgent` answers it with an in-process client (`lib/services/pds/hostedAgent.ts`): `com.atproto.repo.createRecord`, `putRecord`, `deleteRecord`, `applyWrites` and `uploadBlob` write the local repo (each write a signed commit on the firehose) and answer what a PDS answers; `getRecord`, `listRecords` and `describeRepo` of its own repo and `app.bsky.actor.getPreferences` / `putPreferences` are read and stored locally; every other `app.bsky.*` call goes to the AppView (`ACTIVITIES_BLUESKY_APPVIEW_URL`, default `https://api.bsky.app`) through `safeRemoteFetch` without redirects, a 2 MiB body cap and a 10-second timeout, carrying a 60-second service-auth JWT (`lib/services/pds/serviceAuth.ts`: ES256K signed by the repo's key, `iss` the account's DID, `aud` the DID of `ACTIVITIES_BLUESKY_APPVIEW_DID`, `lxm` the method, a random `jti`). Any other method is refused. While the account is off, suspended, disabled, being deleted or deleted, or its domain's PDS is off, every call fails as an ended session whose message says so ("Your Bluesky account on this server is off. Turn it on under “Host my Bluesky account here”." only when its owner turned it off; "… isn’t available right now." while the profile is unapproved, unconfirmed or being deleted; "… is suspended."; or "… is no longer available."), which the sync status, a failed cross-post and the follow, like and repost routes show; the five-minute sync sweep queues a hosted account only while its repo is on. A method name that is not an NSID is refused before any token is made. "Your Bluesky account" shows it read-only with a "Hosted here" badge, the cross-post default and the sync status, and no Unlink, app password, handle check or server-handle claim; unlinking it (`DELETE /api/v1/bluesky/account`), checking its handle or claiming a server handle for it answers 400, and linking an outside account is refused while it exists. The account's `app.bsky.actor.profile/self` record is written inline when the account is created, and after every later profile edit through the queue (so the request does not wait on image work), holding the display name, the bio as plain text with a link back to the fediverse profile, and the avatar and banner as blobs (merged into the current record, so fields a Bluesky app wrote stay); an unchanged record commits nothing, and opening Settings › Other networks queues the write for an account whose record is missing. The CommonJS queue worker (`scripts/maintenance/runQueueWorker.ts`) cannot load the embedded PDS, so a hosted account's Bluesky jobs need the app process's queue runner, QStash or Cloud Tasks.
- **Who a hosted account belongs to.** A hosted repo has an owner (whose account state decides whether it is active: `pds_repos.actorId`, the hosted `bluesky_accounts.actorId`, and its follows and interactions), a hosting profile (the fediverse profile whose domain, username, e-mail and admin role decide the hosting policy, app sign-in and bare-domain handle eligibility) and a viewer (the profile whose Home, notifications and cross-posts the Bluesky features act for). The owner is the Bluesky actor row of the DID (`https://bsky.app/profile/<did>`, with the profile's `accountId`, still a Bluesky actor and never a local profile); the hosting profile and the viewer are the fediverse profile, joined to it by a `bluesky_profile_merges` row (`apActorId` ↔ `blueskyActorId`, with a random `generation` per association). Creating an account writes the repo, the owner and the merge row in one transaction (`establishHostedOwnership` in `lib/database/domains/blueskyAccount/ownership.ts`, inside `initializePdsRepo`); deleting it, finishing a move-out, purging the profile, rejecting a pending account or removing an orphaned hosted row ends the ownership (`endHostedOwnership`, only for the profile the merge names: the merge row goes with the Bluesky actor's hosted account row, that DID's stored session and its follows and interactions, an outside link an older release wrote on the Bluesky actor goes back to the profile, the Bluesky actor keeps its row and `publicId` but loses the account, and the copy a move-out leaves goes back to the profile, so the profile can still delete it and link the moved account). A profile with a merge row cannot link an outside account (`saveBlueskyAccount` throws), unless the merge was left behind by an interrupted delete (no live repo and no hosted account row): linking, or opening Settings › Other networks, ends it. A Bluesky id row that holds a signing key is never owned. The `migrate_hosted_bluesky_ownership` migration moved the accounts created earlier; rows it left alone (a finished move-out's copy, an outside link, a repo whose profile is gone) keep the profile as owner. `lib/database/domains/blueskyAccount/owner.ts` resolves both ways, falling back to the id it is given when no row exists, so every reader is right on either shape: domain functions take the acting profile and key by its owner; hosting checks read the repo owner's hosting profile; only a merge row whose profile is a keyed local actor and whose owner a keyless Bluesky actor on the same account is followed; the effective status comes from `getPdsRepoStatusActor` (by DID: the owner's account, the owner's or merged profile's suspension and deletion, closed when the owner has no account, is a Bluesky actor with no merge row, or the merged profile is gone, not local or on another account), and the firehose filter, the Home sync list and its job make the same checks. A suspended owner also withdraws a bare-domain handle, and keeps the profile from turning the account back on, changing its handle or setting a recovery key. While merged, suspending, disabling or deleting the profile takes the Bluesky account down with it, and the Bluesky actor of a DID a local profile holds reports that profile's suspension and silence (not its sensitive flag), each where it has none of its own (`getModerationStatesForActors`, field by field, so a milder state on the Bluesky actor never masks the profile's suspension): the profile is the DID's `bluesky_accounts` owner resolved to its hosting profile, so an outside link, a hosted account still owned by its profile, or a merged one through a valid merge row; an owner with no valid merge row answers for itself (a split ends it). The feeds that filter moderated authors (Home and the other feeds `getFilteredStatusPage` builds, and `POST /api/v1/statuses/reconcile`) drop a suspended profile's Bluesky posts too, and deleting a suspended or silenced profile leaves that suspension and silence on the Bluesky actor of every DID it held (an outside link, a hosted account it still owns, or the owner a valid merge row joined to it), where that actor has none of its own (no `moderation_actions` row is written), so a suspended profile's Bluesky posts stay out of Home after the link or account is gone (a silence drops them from public feeds only). The copied state stays on the Bluesky actor, even if a new profile links the DID later; an admin lifts it from Admin › Accounts (Remote); rejecting a pending account deletes its hosted account and disowns (keeps) its Bluesky actor row.
- **Posts written in a Bluesky app.** They appear as the account's Bluesky posts after the next Home sync (see Home sync under [Linked Bluesky accounts](#linked-bluesky-accounts)). After each app write the copies follow the repo as it is then, not the write's action (the follow-up runs after the repo lock, under a lock on the post's URI, so the last one to run reads the latest repo): a post no longer in the repo (`deleteRecord`, or a delete in `applyWrites`) loses its copy here at once, tombstoned, and when it was the copy of the hosting profile's fediverse post, that post's cross-post row goes too (the fediverse post stays); a post still there (written again under the same key, even when its delete is handled last) is no longer tombstoned, and a stored copy of a post the app rewrote (`putRecord`, an update in `applyWrites`) is rewritten in place (text, media, content warning) by a later Home sync, not in the app's request: each sync rewrites any newest-50 hosted post whose stored cid differs from the repo's, once the AppView returns that version (only the version the repo holds then is written, so an older view never overwrites a newer one). Deleting the hosted account, or the profile, removes and tombstones every post of it stored here, unless the account moved out (its posts are live on the new PDS). Only the deleted post's own copy goes: the account's stored replies below it stay.
- **The profile.** While merged, the hosting profile shows the account's posts and media beside its own under All, and its posts, media, counts and follower lists under Bluesky (All keeps the profile's own counts and lists) (see A merged profile per network under [Linked Bluesky accounts](#linked-bluesky-accounts)). While the account is active, a signed-out visitor sees its posts and profile too (never its follower lists, its Bluesky replies, or anything else from Bluesky); turned off, suspended, disabled, unapproved, unconfirmed, being deleted or moved out, it is signed-in only like any Bluesky account (Signed-in viewers only, apart from accounts hosted here, under [Linked Bluesky accounts](#linked-bluesky-accounts)).
- **Not yet.** Other records a Bluesky app writes (likes, reposts, follows) are not picked up, and moving an account in is not enabled.

### Multi-actor & account management

- **Multi-actor management** — `/api/v1/actors` and friends (`switch`, `default`,
  `domains`, `delete`, `cancel-deletion`) let one account own multiple actors.

- **Remote-follow resolution** — `GET /api/v1/remote-follow?account=…&target=…`
  resolves where to send a logged-out visitor so they can follow a local account
  (`target`, a local `user@domain`) from their own server (`account`, their
  handle or bare domain). It answers `{ "url": "…" }` built from the remote
  server's advertised `http://ostatus.org/schema/1.0/subscribe` template,
  falling back to Mastodon's conventional `/authorize_interaction?uri={uri}`
  path when that server advertises none. Deliberately unauthenticated — the
  feature exists for visitors with no account here — and read-only; `target`
  must name an actor this instance hosts. Rate-limited in process to 10 requests
  per minute per trusted client IP (`/64` for IPv6, when
  `ACTIVITIES_TRUST_PROXY_IP_HEADERS=true`) plus a 600 requests per minute
  per-process global circuit breaker, answering
  `429 { "error": "Too many requests" }` with `Retry-After`. The inbound half is
  the Mastodon-compatible `/authorize_interaction` **page** (not an API
  endpoint), which this instance advertises in its own WebFinger document, both
  as the OStatus `subscribe` template and as the FEP-3b86
  `https://w3id.org/fep/3b86/Object` intent. A `uri` that is not an account is
  tried as a post (`resolveInteractionStatus`: a stored row by permalink, else
  the store-first action lookup, so blocked servers, non-public notes and posts
  the viewer can't read stay refused) and the page redirects to that post's own
  page, where reply, boost and like are. There is no `Create` intent: no page
  composes a post from a `text` parameter.

- **Remote statuses** — `/api/v1/accounts/:id/remote-statuses` exposes cached
  remote posts for an actor.

- **Bluesky follow lists are read live from the AppView.** For a Bluesky
  account, `GET /api/v1/accounts/:id/followers` and `/following` serve the
  account's real Bluesky lists to a signed-in caller who may read them; see
  Bluesky followers and following under
  [Linked Bluesky accounts](#linked-bluesky-accounts).

- **`hide_collections` hides a local account's follow lists.** For anyone but
  the owner, `GET /api/v1/accounts/:id/followers` and `/following` answer an
  empty list, `GET /api/v1/accounts/familiar_followers` neither answers for the
  account nor names it, friends-of-friends suggestions do not draw on its
  follows, and the web pages say the list is hidden
  (`areFollowListsHidden`, `lib/services/accounts/followListsHidden.ts`; a new
  surface that lists follows asks it too). Counts stay visible, as on Mastodon.

- **Remote follow lists are read live from the remote collections.** Mastodon
  answers `GET /api/v1/accounts/:id/followers` and `/following` for a remote
  account from the relationships it already knows about, so a small instance
  shows one local follower and nothing followed. For a remote actor these two
  routes instead read the actor's own `followers`/`following` ActivityPub
  collections (`lib/services/mastodon/remoteFollowCollection.ts`), signed by
  the federation signing actor when one is available, and serialize each listed
  actor as an Account entity. The remote page URLs ride in the Mastodon
  cursors — the Link header's `max_id` carries the page's `next` and `min_id` its
  `prev` — so an unmodified client paginates by sending them back. When the
  remote is consulted, a URL cursor is accepted only for a page of that actor's
  collection and is a `400` otherwise; `limit` is echoed in the Link header but
  the page size is the remote server's, capped at 80. Only a signed-in viewer
  triggers the remote read: an anonymous caller, a blocked domain, an unreachable
  server or actor document, a page in a shape the reader does not handle, and a
  hidden collection (Mastodon's "hide your social graph", which publishes a size
  but no page) all fall back to the locally-known rows, so the old behaviour is
  the floor — and on that fallback a URL cursor is ignored and the first local
  page served. Each page resolves at most 20 actors this instance has never
  stored (five at a time, each a `recordActorIfNeeded`) and drops the rest of
  that page's unknowns; a resolved page is cached for 60 seconds per actor,
  field and page, with concurrent misses sharing one fetch. The cache bounds
  repeat opens only, since a page URL is client-chosen; a cap of four uncached
  remote reads in flight per database instance (one per process today) is what
  bounds a flood, answering the local rows past it. Activity.next's own
  ActivityPub `followers` and `following` collections still publish only
  `totalItems`, so another Activity.next instance cannot list this instance's
  users this way yet.

### Account archives

- **Account archive export** — `POST`/`GET /api/v1/account/archives` request and
  list the signed-in account's data exports, and
  `GET /api/v1/account/archives/:id/download` streams (or, on object storage,
  redirects to a short-lived signed URL for) a finished one. These are **not** a
  Mastodon API: Mastodon has no archive endpoint (its export is a web-UI
  action), so no client is expected to call them, they use the web session, not
  an OAuth scope, and they answer `404` to anyone but the owning account. The
  archive's top level follows Mastodon's export (`actor.json`, `outbox.json`,
  `likes.json`, `bookmarks.json`, media files), so a Mastodon-format importer
  can read it; everything else lives under `activities.next/`. Mastodon's
  limit is one request per 6 days in code and 7 in its documentation; this
  server uses 7. `POST` answers `429` with `nextAllowedAt` and a `Retry-After`
  header both while an export is running and inside the 7 days. The web client
  names the actor it loaded the page as — the `actorId` query parameter on
  `GET`, the `actorId` JSON field on `POST`; when it differs from the
  signed-in actor, both answer `409` `{ "error": "Actor changed" }` before
  anything is read or written, and a request without `actorId` (an API
  client's) keeps working. See [Account data export](architecture.md#account-data-export).

- **Account archive import** — These routes, which back Account & security →
  Import and export (`/account/import-export`), use the signed-in web session
  and bind every import to the current actor; they do not use an
  OAuth scope. Error JSON has Mastodon's `{ "error": "…" }` shape. `OPTIONS`
  preflight on each route returns `200` with CORS headers. The shared
  `AuthenticatedGuard` returns `403` for missing same-origin proof, suspended
  or disabled actors, or unconfirmed accounts; without a session it redirects
  with `303` for browser navigation and `307` otherwise. These preflight and
  session-guard responses apply to every route; the table lists each method's
  own responses as well.

  | Method and route                         | Request                                                                            | Success response                                                                             | Other route statuses                                   |
  | ---------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
  | `GET /api/v1/account/imports`            | Optional `actorId` query parameter                                                 | `200`: array of at most 20 import objects                                                    | `403`, `404`, `409`                                    |
  | `POST /api/v1/account/imports`           | Optional `actorId` query parameter; raw ZIP body                                   | `202`: import object                                                                         | `400`, `403`, `404`, `409`, `413`, `422`, `503`        |
  | `POST /api/v1/account/imports/presigned` | Required JSON `size` (positive safe integer); optional `actorId` in query or JSON  | `202`: import object plus `uploadUrl: string \| null` and `directUploadPath: string \| null` | `400`, `403`, `404`, `409`, `413`, `422`, `503`        |
  | `GET /api/v1/account/imports/:id`        | Optional `actorId` query parameter                                                 | `200`: import object, plus `report` when the import is `done`, `failed` or `cancelled`       | `403`, `404`, `409`                                    |
  | `POST /api/v1/account/imports/:id`       | Optional `actorId` query parameter; raw ZIP body                                   | `202`: import object                                                                         | `400`, `403`, `404`, `409`, `413`, `422`, `503`        |
  | `POST /api/v1/account/imports/:id/start` | JSON `{ "actorId"?: string, "options"?: ImportOptions }`; optional `actorId` query | `202`: import object                                                                         | `400`, `403`, `404`, `409`, `413`, `422`, `429`, `503` |
  | `DELETE /api/v1/account/imports/:id`     | Optional `actorId` query parameter                                                 | `202`: import object with `status: "cancelled"`                                              | `403`, `404`, `409`                                    |

  `options` accepts the `likes`, `bookmarks`, `profile` and `settings` boolean
  fields, plus `repliesToOthers` (`"skip"` or `"keep"`). The boolean fields
  default to `false`; `repliesToOthers` defaults to `"skip"`. Unknown option
  keys are stripped. Each import object contains
  `id`, `status`, `kind`, `phase`, `progress`, `createdAt`, `startedAt`,
  `finishedAt` and `lastErrorCode`. `progress` contains source actor/followers
  identifiers, status order, catalog stage/index, total/completed/skipped item
  counts and, after start, the selected options; when the profile option
  skipped the avatar or header, it also carries `profileImageSkips`
  (`media_quota_exceeded`, `media_invalid` or `content_refused`), and when
  entries of
  `bookmark_folders.json` could not be restored, `bookmarkFolderSkips` counts
  them by reason (`bookmark_folder_too_large`, `bookmark_folder_invalid`,
  `bookmark_folder_name_invalid`, `bookmark_folder_limit`,
  `bookmark_folder_conflict`). The two reasons for an entry that could not be
  read count entries; the others count folders once, however many entries a
  split folder became. It does not expose upload
  tokens or lease data. `GET /api/v1/account/imports/:id` adds a `report`
  field, but only once the import is `done`, `failed` or `cancelled` — never
  while it is `queued` or `running`, and never in the list route's objects.
  `report` groups the import's catalog items by outcome: `done` counts by
  item kind, `skipped` and `failed` count by reason code (`unknown` for a
  row without one), each as `{ [kind or reason]: count }`.

  The presigned request requires `size` because the S3 PUT URL signs that exact
  content length and expires after 15 minutes. It also signs
  `Content-Type: application/zip`, so the PUT must send exactly that type. When
  storage cannot provide a presigned URL—local-file storage or an S3 upload over
  5 GiB—`uploadUrl` is `null` and `directUploadPath` names the import's streamed
  upload route.

  Each route checks the optional `Activities-Expected-Actor` header and returns
  `409` when it names another actor. A mismatched `actorId` query/body value is
  also `409`. Other `409`s indicate an active import, an import that is not
  queued, an existing upload, a finished cancellation, an incomplete upload at
  start (a missing or empty stored object, or a mismatch between its stored
  size and the declared size) or an archive change detected during start.
  `413` means an upload exceeds the configured size. `422` means a
  moved/deleting actor, unsupported archive or invalid start options; `429` is
  the per-account start limit and includes `Retry-After`. `400` covers
  malformed request JSON, an invalid presigned `size` field or a missing
  streamed upload body. An unsupported or malformed ZIP is rejected with `422`
  at start. `503` covers unavailable storage, upload signing or queueing. See
  [Account data import](architecture.md#account-data-import).

### Observability

- **Browser Web Vitals** — `POST /api/v1/web-vitals` takes a same-origin,
  sampled report of LCP, CLS and INP from this app's own pages and writes it to
  the server log; it is off (404) unless `ACTIVITIES_WEB_VITALS_SAMPLE_RATE` is
  above zero. See [Browser Web Vitals](architecture.md#browser-web-vitals).

### Admin & per-domain settings

- **Admin CRUD extras** — custom emoji, domain allow/deny lists (with import),
  announcements, filters, and rules management under `/api/v1/admin/*` and
  `/api/v2/admin/*`. Custom emoji accept PNG, JPEG, WebP, GIF and AVIF but must
  be **static**: an animated upload is `422 { error }`, because `static_url`
  would otherwise be animated.

- **Rules, announcements and reports per served domain** — Mastodon has one
  list of each per server; with several served domains each can be scoped.
  `instance_rules.domain` and `announcements.domain` are nullable, null meaning
  every domain (a server rule, an announcement for all). On the visited host
  (`headerHost`), `GET /api/v1/instance/rules` and the `rules` of
  `GET /api/v1/instance` and `GET /api/v2/instance` return the server rules
  followed by that domain's own rules (the primary and an unknown host get the
  server rules only; ids are unique, one table), `GET /api/v1/announcements`
  returns the every-domain announcements plus the visited host's, and
  `POST /api/v1/reports` answers
  `422 { "error": "Validation failed: Rule ids does not reference valid rules" }`
  for a `rule_ids` entry that is not visible on that host; citing rules makes
  the report a `violation`, as Mastodon's
  ReportService does.
  A report stores `reports.domain`, the domain of the reported profile (the host
  of its actor id, also for a forwarded `Flag`); the migration backfilled it.
  Admin: `GET /api/v2/admin/rules` lists one scope (no `domain`: the server
  rules; `?domain=<served domain>`: that domain's own rules), `POST` takes
  `domain` (null/absent: a server rule), a rule keeps its domain, reordering is
  a `position` update within its scope, and the primary domain has no rules of
  its own (`422`, `code: primary`; `unknown` and `invalid` for other refusals).
  `POST`/`PATCH /api/v2/admin/announcements` take `domain` (null: every domain;
  any served domain, the primary included) and `GET` takes `?domain=` to list
  one domain's own announcements. `GET /api/v1/admin/reports` takes `domain`
  (reports about profiles on that served domain, kept in the `Link` pagination
  URLs) and every Admin::Report carries `domain`. Moderators and the report
  queue stay server-wide, and a moderator may set any rule on a report (admin
  `PUT /api/v1/admin/reports/:id`, which still answers "Unknown rule id").

- **Per-domain feature switches** — `GET`/`PATCH /api/v1/admin/domains/:domain`
  carry `disabledFeatures` (a list of `fitness`, `explore`, `messages`; `[]` or
  null for none; the primary is refused with `422`, `code: primary`). A feature
  is on for a visitor when the server switch (Admin › Server settings) is on and the
  visited domain does not list it. Like the server switches it only changes
  navigation and the bootstrap `features`, never routes.

The standard Mastodon **admin moderation** cluster is implemented:
`GET /api/v1/admin/accounts`, `GET /api/v2/admin/accounts`,
`GET /api/v1/admin/accounts/:id`, `POST /api/v1/admin/accounts/:id/action`, the
`approve`/`reject`/`enable`/`unsilence`/`unsuspend`/`unsensitive` state actions,
`DELETE /api/v1/admin/accounts/:id` (suspended-first), and the reports API
(`GET`/`PUT /api/v1/admin/reports[/:id]`, `assign_to_self`/`unassign`/`resolve`/
`reopen`). See the admin id-space divergence above. `warning_preset_id` and
`send_email_notification` on the account action endpoint are accepted and
ignored (no moderation-mail/presets subsystems). A moderator can't restrict,
reject or delete their own account or any of its profiles: the action,
`reject` and `DELETE` endpoints answer `403` ("You cannot moderate your own
account").

---

## Contributor rules

Read the applicable rules below before changing this subsystem. The mandatory workflow remains in [AGENTS.md](../AGENTS.md) and [CONTRIBUTING.md](../CONTRIBUTING.md).

- [Client-Facing Entity IDs](#agents-client-facing-entity-ids)
- [Zod Validation in API Routes](#agents-zod-validation-in-api-routes)
- [ActivityPub & JSON-LD](#agents-activitypub-json-ld)
- [A Fetched Document's Own id Is Not Evidence](#agents-a-fetched-document-s-own-id-is-not-evidence)
- [Actor Usernames Are Case-Insensitive](#agents-actor-usernames-are-case-insensitive)
- [Status Posts & Actions](#agents-status-posts-actions)
- [Local Usernames Are Actor-Id Path Segments](#agents-local-usernames-are-actor-id-path-segments)
- [Local Actors ("does this server host this actor?")](#agents-local-actors-does-this-server-host-this-actor)
- [Who May See an Actor's Statuses](#agents-who-may-see-an-actor-s-statuses)
- [Publicly Readable Status Ids](#agents-publicly-readable-status-ids)

<a id="agents-client-facing-entity-ids"></a>
<a id="review-mastodon-and-fediverse-interoperability-quirks"></a>

### Client-Facing Entity IDs

- **An id that leaves the server is the `publicId`, and it is produced by `getClientStatusId` / `getClientActorId` (`@/lib/utils/publicId`) — never by `urlToId(status.id)`.** Statuses and actors are addressed internally by their ActivityPub URI, but the Mastodon API and the web status path emit the row's UUIDv7 `publicId`; the two helpers wrap the "publicId, else the legacy encoding" fallback that pre-backfill rows and unstored remote actors still need. A new serializer that reaches for `urlToId` regresses that one field to the legacy shape while every sibling field emits a UUID — the kind of bug no single response looks wrong enough to reveal.
- **`account.url` / `account.uri` carry the full Actor URI (e.g. `https://domain/users/username`), while `account.id` is the opaque client-facing identifier; `status.id` / `status.uri` split the same way.** The id and the URI are different things and neither is derivable from the other: do not replace `account.url` with `account.id` for Actor URI lookups (that causes 404s in follow request routes), and do not "simplify" an id-accepting route into taking a URI.
- **Emission is narrow, acceptance is permanent.** Every id form the instance ever handed out still resolves on input, and for status and actor ids there are exactly two boundaries that do it: `lib/services/mastodon/resolveClientId.ts` for the API (`resolveStatusIdParam`/`resolveActorIdParam` and their batch `…Params` forms — `publicId`, colon-encoded, `apurl_`, raw ActivityPub URI) and `app/(timeline)/[actor]/[status]/resolveStatusFromPath.ts` for the web status page (`publicId`, sha256 URL hash, percent-encoded remote URI, bare local status-id tail). A new id-accepting route goes through them instead of calling `idToUrl` itself, and the legacy branches are never pruned — cached client ids and old links depend on them indefinitely. The one exception is the entity itself going away: a stored Bluesky post pruned for age (`lib/services/bluesky/prune.ts`) loses its `publicId`, so an earlier short link or cached client id for it is not found; its full Bluesky address still resolves once the post is fetched again.
- **A media attachment has TWO client-visible ids, and the status edit and create routes accept both where applicable.** `POST /api/v2/media` answers with the numeric `medias` row id; a status's `media_attachments[].id` is the attachment row's own UUID. Mastodon has one id where this instance has two, so a client that only ever saw the status — a focal-point drag in Elk or Ivory — can only send the UUID, which `toMediaRowId` rejects outright, and `PUT /api/v1/statuses/:id` answered 422 for every third-party media edit. `resolveStatusAttachmentMediaIds` (`lib/services/statuses/mediaIds.ts`) is that third acceptance boundary, mapping the UUID through the status's own attachments before either `media_ids` or `media_attributes[][id]` reaches a media path; an id that is already a media id passes through untouched. It lives beside the other media-id helpers rather than in `resolveClientId.ts` because it resolves a different id space against one status. **The UUID branch is permanent** — it is what every already-published status hands back. `POST /api/v1/statuses` (`resolveStatusMedia`) adds the matching delete-and-redraft path for `media_ids`: `deleteStatus` records each deleted local attachment's `attachmentId -> mediaId` in `deleted_attachment_media` for 7 days (`DELETED_ATTACHMENT_MEDIA_TTL_MS`), and `resolveStatusMedia` resolves any non-row id through `getDeletedAttachmentMediaIds` for `currentActor.id` before deduplicating and calling `getAttachmentsFromMediaIds` (storing the resolved `medias` row ids on scheduled statuses). Note these two status routes are the only places a media id legitimately arrives non-numeric; every comparison against `medias.id` still goes through `toMediaRowId` (see **Database Compatibility Guidelines** in `docs/maintenance.md`).
- **An attachment the Mastodon serializer cannot describe is `type: "unknown"`, never `null` — a `null` took the entire status off the API.** `getMastodonAttachment` covers image, video, and animated `gifv` attachments; an unresolvable clip or an `audio/mp4` upload (an accepted type) without stored duration falls back to `unknown`. Returning `null` was not a degraded entry, it was a fatal one: `media_attachments` is `MediaAttachment.array()`, so `getMastodonStatus`'s closing `Mastodon.Status.parse` threw, `getMastodonStatuses` caught it and dropped the status from the page as "un-hydratable", and a single-status GET errored — the post becomes invisible to every Mastodon client while the web UI still shows it. `unknown` carries the id, url, description and blurhash without claiming dimensions the row does not have. The id matters too: an attachment a client cannot name is one an edit cannot preserve.
- **`lib/client.ts` never re-encodes an id — it sends back exactly what it was handed.** Because the accept side takes all three forms, encoding on the way out buys nothing for a legacy id or a raw URI and actively corrupts a `publicId`: `urlToId` parses a bare UUIDv7 as a URL host and returns it with a trailing colon, a value `isPublicId` rejects and `idToUrl` mangles, so no resolver can reach the row. Ids in a query param or a JSON body go out verbatim; the only transformation left is `toIdPathSegment` (`@/lib/utils/urlToId`) for an id going into a URL **path** segment, and it encodes a raw AP URI, whose slashes would otherwise split the route, and percent-escapes a colon id holding `?`, `#` or `%` (a legacy query or fragment id, or a path with a percent escape), since a route decodes its param once.
- **A pagination cursor is an entity id, so it flips with the entity.** A `max_id`/`min_id`/`since_id` value the client sends back must be the value it was shown, which is why status cursors go through `getClientStatusCursors` (`lib/services/mastodon/clientCursor.ts` — it resolves off-page boundary statuses in one batched query) and admin account cursors through `getClientActorId`.
- **Never join two serialized payloads on an id; join on the ActivityPub URI.** The URI is stable and encoding-independent, while an id's shape depends on whether that row has a `publicId`. `serializeAdminReports` keys its status map on `status.uri` for exactly this reason.
- **Resolving a batch of ids is one query, not one per id.** Use the `…Params`/`getActorPublicIds`/`getStatusPublicIds` batch forms when serializing or accepting a whole page, never a `map` of point lookups.
- Background: [Architecture → Public Identifiers](architecture.md#public-identifiers) and the [Public ID Backfill](maintenance.md#public-id-backfill) note.

<a id="agents-zod-validation-in-api-routes"></a>
<a id="review-api-routes"></a>

### Zod Validation in API Routes

- **Always use `safeParse`**, never `.parse()`, in API route handlers. `.parse()` throws an unhandled `ZodError` that propagates as a 500; `safeParse` lets you return a proper 4xx response.
- For string columns with a database size limit (e.g. `varchar(255)`), add a matching `.max(255)` constraint in the Zod schema to prevent runtime DB errors.
- When a text column is nullable, use `.transform((v) => v || null)` to convert empty/whitespace-only strings to `null`. Keep this normalization consistent between create and update paths. On a PATCH field where `undefined` means "leave unchanged" and `null` means "clear the column", never place `.nullish()` before `.transform((v) => v || null)` — it collapses `undefined` (omitted) into `null` (explicit clear) and wipes the column whenever the caller omits the key.

  ```typescript
  const UpdateNameRequest = z.object({
    name: z
      .string()
      .trim()
      .max(255)
      .transform((v) => v || null)
  })

  const parsed = UpdateNameRequest.safeParse(json)
  if (!parsed.success) {
    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: { error: 'Invalid input' },
      responseStatusCode: 422
    })
  }
  ```

#### Responses, CORS and request handling

- **Responses go through `apiResponse` / `apiErrorResponse` from
  `@/lib/utils/response` — never `Response.json()`.** On CORS-enabled routes
  (those exporting `OPTIONS`), use `apiResponse` even for errors so CORS headers
  are sent; reserve `apiErrorResponse` for non-CORS routes or middleware. A
  route consumed only by the internal web client (via `lib/client.ts`) needs no
  `OPTIONS` handler or CORS preflight, even with `allowedMethods`.
- **Error bodies use Mastodon's `{ error: 'message' }` shape, never
  `{ status: … }`.** The shared `apiErrorResponse` / `apiCorsError` / `codeMap`
  helpers already emit `{ error }`; an inline error body must too
  (`data: { error: '…' }`). Mastodon clients read the message from `error`, so a
  `{ status: … }` body breaks them. Only success acks
  (`DEFAULT_200`/`DEFAULT_202`) keep `{ status: … }`.
- **State-changing routes (POST/PUT/PATCH/DELETE) that authenticate a cookie
  session manually — rather than through the standard guards — explicitly
  verify same-origin proof via `hasSameOriginProof`
  (`lib/services/guards/sameOriginProof`) to block CSRF.** The shared guards
  (`AuthenticatedGuard`, `AdminApiGuard`, …) already enforce this.
- **Fetch and apply the actor's active content filters even for unauthenticated
  requests (`getActiveFiltersForActor`)**, so timeline and detail/context views
  filter consistently.
- **Don't case-normalize identity fields (e.g. lowercasing an email) in a
  single endpoint while the rest of the stack treats them case-sensitively** —
  a partial change splits lookups. Case-handling must be holistic across the
  codebase.
- **Mastodon-compat mutation responses return the affected entity even when the
  actor can't otherwise read it** — e.g. removing a bookmark from a
  now-unreadable status still returns the full `Status` with
  `bookmarked: false`, not a redacted one.

<a id="agents-activitypub-json-ld"></a>

### ActivityPub & JSON-LD

ActivityPub objects are **JSON-LD**, so the same logical object can arrive in many shapes (`type` as a string, array, CURIE, or full IRI; recipients as a single value or an array; id references inline or as nested objects; varied `@context` orderings and extension vocabularies). Do **not** lock the wire format to a single shape with strict schemas — be liberal in what you accept and canonical in what you emit.

- **Canonicalise every inbound ActivityPub document with `compactActivityPub` from `@/lib/activities/jsonld` before validating or processing it.** It runs the real `jsonld` processor, compacting against one canonical context so downstream code (and the Zod schemas) can rely on a predictable shape: bare `type` terms, id references as strings, and `to`/`cc`/`tag`/`attachment` always arrays. **Any new entry point that parses an untrusted remote AP note/activity/actor MUST compact first.** Already wired: the shared inbox (`app/api/inbox/route.ts`), the per-user inbox (`app/api/users/[username]/inbox/route.ts`), `getActorPerson`, `getActorPosts`, and `getNote` (so `getRemoteStatus` and boosted-note resolution inherit it). `compactActivityPub` is generic (`<T>(input: T) => Promise<T>`), preserves the document's logical shape, and falls back to the raw input on any processing error. `getActorPosts` hands each outbox item its own copy of the page's `@context` before compacting it, so it truncates a page to `MAX_OUTBOX_PAGE_ITEMS`, refuses a page whose context exceeds `MAX_INHERITED_CONTEXT_ENTRIES` (`lib/activities/inheritActivityPubContext.ts`), and resolves items a few at a time — otherwise an O(entries + items) response costs O(entries × items) in allocations and JSON-LD work.
- **The processor must never dereference remote `@context` URLs at runtime** (SSRF/DoS vector). Contexts are bundled as committed offline assets under `lib/activities/jsonld/contexts/` and served by `offlineDocumentLoader`; unknown context URLs resolve to an empty context (extension terms we consume still survive via `EXTENSION_TERM_FALLBACK_CONTEXT`, while unrecognised terms are ignored). Add new contexts as bundled assets, never as network fetches. `jsonld` (via `rdf-canonize`) is a heavy, Node-only dependency that breaks under jsdom, so it is imported **lazily** inside `compactActivityPub` — keep it that way so it never enters component/jsdom test module graphs.
- **Extension `type`s and properties that are not defined in the bundled ActivityStreams context belong in `EXTENSION_TERM_FALLBACK_CONTEXT`** (reused directly by `CANONICAL_CONTEXT`), otherwise compaction either emits a CURIE (e.g. `toot:Emoji`, `as:Hashtag`, `schema:PropertyValue`) that strict `type` validators drop, or — when a sender only declares the term in an unresolvable remote context — expands it to a blank node that `stripJsonLdArtifacts` deletes. If you start matching on a new non-AS2 `type` or property, add it to `EXTENSION_TERM_FALLBACK_CONTEXT` **and a regression test** asserting it survives compaction with and without an inline context.
- **A term this instance WRITES onto a Note must be declared in the context it sends, not only
  aliased inbound.** `CANONICAL_CONTEXT` governs what we accept; `NOTE_ACTIVITY_CONTEXT`
  (`lib/activities/noteContext.ts`) is what we emit. This is the outbound mirror of the aliasing
  rule above and it fails the same silent way: JSON-LD is context-driven, so a term the document
  never defines expands to a blank node and `stripJsonLdArtifacts` deletes it. The note keeps its
  content and quietly loses the rest — no error, no build warning, and no test failure, because
  every result-based assertion still passes. Mastodon reads the JSON without processing it; a
  conformant receiver — GoToSocial, or another activities.next, whose inbox runs
  `compactActivityPub` — silently loses the terms.
  - **Eight surfaces carry a Note and all eight send `NOTE_ACTIVITY_CONTEXT`:** `sendNote`'s Create,
    `buildUpdateNoteActivity` / `sendUpdateNote`'s Update, `sendQuoteRequest`'s `instrument`, the AP status GET, the `/replies`
    collection, the user outbox page, the `featured` collection, and the `outbox.json` writer in
    `scripts/backup/actorArchive.ts`. It supersets `QUOTE_ACTIVITY_CONTEXT`, so a surface on it also
    satisfies the quote vocabulary's own requirement; the other quote activities
    (Accept/Reject/Delete) echo ids rather than Notes and keep the narrower one. The archive's
    likes/bookmarks collections share the outbox writer but hold bare ids, so the extra definitions
    are inert there.
  - **Both emitters build these fields through `lib/activities/quoteNoteFields.ts` and emit
    `interactionPolicy` and the quote aliases unconditionally** — `getNoteFromStatus` for delivery,
    `toActivityPubObject` for fetch — so the rule binds every note-carrying surface, quote post or
    not.
  - **Both emitters build `content` through `getStatusWireContent` (`lib/utils/getStatusWireContent.ts`),**
    converting stored Markdown with `convertMarkdownText` for local statuses (`isLocalActor`), with links on the
    author's own served domain and the relative links of older stored posts made absolute, so
    fetched and delivered local Notes and poll Questions carry the same rendered HTML `content` (and
    matching `contentMap`), while stored remote statuses (such as replies embedded in `/replies`)
    keep their stored HTML unchanged (never sanitized on write; it is sanitized when read for display, the API or email).
  - The same wire-content builder applies `addQuoteFallbackToContent`, which prepends Mastodon's legacy quote fallback — `<p
class="quote-inline">RE: <a href="…">…</a></p>` — to both emitters' `content` and the Mastodon
    API status/edit serializers on a live (pending/accepted) edge, preferring the original status
    web url over the bare ActivityPub id, skipped when the content already carries the quoted url or
    id; it is plain HTML rather than a JSON-LD term, so no context entry is involved, and it is
    never stored into `status.text`, and `post.tsx` hides the `quote-inline` marker whenever it
    renders a quote card (see [Link Preview Cards](architecture.md#agents-link-preview-cards) for
    the sanitizer/extractor half).
  - `interactionPolicy` arrives through a spread (`getInteractionPolicyFields`), so grepping for the
    literal key finds nothing: check the spreads.
  - Poll Questions share `getPollQuestion` between `toActivityPubObject` and
    `getNoteFromStatus`, including `votersCount` for both single- and multiple-choice polls.
    Both also carry an attachment's
    `blurhash`/`focalPoint` and the `Hashtag`/`Emoji` tag TYPES, none of which the bundled
    ActivityStreams context defines. `focalPoint` needs `"@container": "@list"` or a processor is
    free to reorder the `[x, y]` pair.
  - Outbound Notes and Questions carry `contentMap` keyed by the status's valid
    declared `language` (sent as stored with underscores as hyphens, `zh_TW` as `zh-TW`; a code whose subtags do not fit RFC 5646, such as an over-long one, sends no map), as
    Mastodon does, plus `summaryMap` when the summary is non-empty (Mastodon reads
    `summaryMap` but does not send it on Notes). `getLanguageMapFields` reuses status creation's `parseLanguageCode`
    validation; an absent or invalid language emits neither map, and
    `detectedLanguage` is never substituted. Each map contains exactly the
    corresponding `content` or `summary`, including any quote fallback in the
    final content. Both terms are defined by the ActivityStreams context's
    `@language` containers, so delivery, fetch, quote-request instruments and
    archives need no additional context terms.
  - One caveat on the outbox page: its context sits on the `OrderedCollectionPage`, so embedded
    Notes inherit it only from a receiver that processes the page as one document — and OUR reader
    does not, `getActorPosts` compacting each `orderedItems` entry on its own. That is a
    pre-existing limitation of the reader, not of the emitted page.
  - Each surface is pinned by a `@context` assertion (`lib/activities/index.test.ts`,
    `sendUpdateNoteJob.test.ts`, the three route tests, and `scripts/backup/actorArchive.test.ts`)
    because a revert is invisible in results; `lib/activities/quoteNoteFields.test.ts` and
    `lib/activities/jsonld/index.test.ts` prove the round trip. The tag TYPES are the exception a
    round trip cannot cover — `stripJsonLdArtifacts` recovers a blank-node `type`, so our own reader
    keeps them either way; they are pinned by asserting the context declares each under the IRI we
    accept it as.
- **One source of truth keeps extension terms alive for both inline and remote-only senders.** `EXTENSION_TERM_FALLBACK_CONTEXT` defines every non-core extension type and property this server reads and is used in two places: `CANONICAL_CONTEXT` (compaction target) and `normalizeInputContext` (prepended to every inbound `@context` at lowest precedence, before `security/v1` and any sender contexts). Because the bundled ActivityStreams context sets `"@vocab": "_:"`, a term present in `CANONICAL_CONTEXT` without a matching input fallback expands to `_:term` whenever a sender only declares it in an unresolvable remote context (Pleroma/Akkoma litepub, Lemmy, GoToSocial) or omits `@context`, and `stripJsonLdArtifacts` then deletes `_:term`. Sharing one object keeps both in lockstep, lets any sender's own inline definition win, and marks plain string terms with `@language: null` so a real document default `@language` does not wrap them into language-tagged value objects (a sender that defines such a term itself and also sets a default language still gets it dropped). This is the same lowest-precedence fallback trick that keeps litepub actors' `publicKey` readable via `security/v1`.
- **Keep the Zod schemas liberal, not strict.** Model only the fields you consume; never `.strict()`; tolerate unknown tag/attachment kinds via the `z.looseObject({})` fallback in the `Tag`/`Attachment` unions (`z.looseObject` is valid Zod v4 — see `lib/types/activitypub/actor.ts`); never Zod-validate `@context`. Narrow loose values back to fully-valid known shapes at the consumption boundary with `safeParse` (e.g. `getTags`/`getAttachments` return only valid `KnownTag`/`Document` via `KnownTag.safeParse`/`Document.safeParse`). `getAttachments` reads all four ActivityStreams media attachment types — Mastodon's `Document` and the `Image`/`Video`/`Audio` that Pixelfed, Friendica and Funkwhale send — plus a `url` given as a Link or an array of Link renditions, and normalises each to a `Document`; a missing `mediaType` defaults by kind (`image/jpeg`, `video/mp4`, `audio/mpeg`), except on a `Document`, which is dropped without one.
- **An actor's `publicKey` may be an array.** The `Actor` schema (`lib/types/activitypub/actor.ts`) still outputs a single key object, chosen by `selectDefaultActorPublicKey`: among the entries shaped as a key (id, owner, `publicKeyPem`; a Multikey is skipped) it prefers the `#main-key` entry, else the first, and an empty or all-invalid array fails the parse. When a signature names a key, `getSenderPublicKey` first narrows the array to the entry whose normalised id equals that `keyId`, so a request signed with a non-default key resolves when the key is fetched (an actor not yet stored, or the throttled refresh below; the stored row keeps only the default key, so for a stored actor this is best effort); the narrowed entry then goes through the same owner checks as a single key, so an entry owned by another actor is rejected.
- **Inbound HTTP signatures accept RFC 9421 as well as draft-cavage; outbound signs draft-cavage by default and RFC 9421 for hosts that need it.** `ActivityPubVerifyGuard` accepts both, so a peer that has moved to RFC 9421 HTTP Message Signatures still delivers, while every peer can still read what we send: a request with a `Signature-Input` header is verified as RFC 9421 (`rsa-v1_5-sha256` or `ed25519`, `alg` checked against the key type and inferred when absent), any other request as draft-cavage exactly as before. A 9421 `POST` must cover `content-digest` and its RFC 9530 `Content-Digest` must match the body; the target URI and other derived components come from our own view of the request (trusted host, https), so a signature made for another host or path fails. Both schemes share the freshness window, the `keyId` resolution, the domain policy check, the key-rotation refresh below and the forwarded-delivery handling. Outbound, `signedActivityPubRequest` (`lib/activities/signedRequest.ts`) signs draft-cavage by default and RFC 9421 (`sig1`, `@method` + `@target-uri` + `content-digest`, `created`, `rsa-v1_5-sha256`) for a host that has answered the other scheme, with one bounded retry under the alternate scheme on `401` (POST, plus any other `4xx` except `404`/`409`/`410`/`413`/`429` when the POST was signed RFC 9421) or `401`/`403` (GET); a scheme learned by an inbox delivery is persisted per normalized host in `remote_signature_schemes` (other requests learn into the process cache only; 7-day TTL, lazily refreshed at most once per 24 h and pruned by the maintenance sweep, `runActorDeletionSweepSteps`) behind a 5-minute positive/negative in-process LRU cache. RSA-PSS, ECDSA, HMAC, Multikey keys and a nonce replay cache are out of scope. See **Inbound Forwarding & Verification** in [architecture.md](architecture.md#inbound-forwarding--verification) for the required components.
- **Followers are synchronized with FEP-8fcf (`Collection-Synchronization`), and a wrong, partial or empty answer never removes a follow.** Code in `lib/services/federation/followersSync/`.
  - Sending: only followers-only deliveries carry it, as on Mastodon (whose `DistributionWorker` sets `synchronize_followers` for private-visibility statuses only): an activity addressed to the sender's stored followers collection (`<actor id>/followers` when none is stored) and to no spelling of Public. Public and unlisted deliveries carry none. The header has `collectionId` (that followers URL), `url` (`<actor id>/followers_synchronization`) and `digest` (XOR of the SHA-256 of each follower id on the inbox's `scheme://host`, hex). It is computed once per fan-out in `enqueueDeliveries` (one follows query) and sent unsigned by `DeliverActivityJob`; an inbox host with none of the sender's followers (a relay) gets no header, and a failure to compute it only drops the header. Only these followers fan-outs carry it: deliveries sent straight to one inbox (Follow, Accept, Undo, and the likes and other interactions `publishInteractionDelivery` in `lib/activities` queues) carry none.
  - `GET /users/:username/followers_synchronization` needs a signed request (401 unsigned, 403 for a blocked domain) and lists only the accepted followers on the signer's own `scheme://host`, unpaged; the follows query filters on the requester's host (`follows.actorHost`) and the exact `scheme://host` prefix is applied to what it returns.
  - Receiving: both inboxes hand the header to `scheduleFollowersSync`, which runs after the response and contains every error. It queues `SynchronizeFollowersJob` only for a remote, non-Bluesky sender whose stored followers URL equals `collectionId`, with `url` on the sender's scheme and host and a digest that differs from ours. At most one job per sender and one per sender host is queued per 15 minutes: the window is claimed before the job is published (and released if publishing throws), and is checked before any database read. A "digest matches" answer is cached per sender and digest for 5 minutes. These caches are keyed by the verified signer id and are per process; the backoff below is stored.
  - The job fetches `url` signed by the federation signer (no cross-host redirect, ActivityPub content type, `id` equal to `url`, at most 50,000 items, a paged collection refused) and acts only when the digest of the listed ids on the signer's host equals the header digest. Then an Accepted follow the list leaves out is undone (`undoFollow`), a listed Requested follow is accepted, and a listed local actor with no follow sends an Undo Follow, only to an inbox on the sender's own scheme and host (the listed ids are matched against local accounts in one batched query). Duplicate Accepted rows for one actor (`follows` has no unique constraint) send one Undo, and every such row is marked Undo. An Undo for a follow we never stored goes to the sender's shared inbox, or to its own inbox when the shared one is on another origin. A collection with `first` or `next`, or with no item list, is refused. Membership ignores case and a trailing slash, so a spelling difference keeps a follow. **Hard invariant:** when the list names none of our accounts on the signer's host, or the header digest is all zeros, while at least one of them has an Accepted follow of the sender, nothing changes: the job logs a warning, records `empty_list_kept_followers` on the trace and backs off.
  - **Backoff:** after a refused answer (any non-200 other than 429 or a 5xx, a 200 that is not an ActivityPub document, an invalid, paged or oversized collection), a digest mismatch, the empty-list invariant above, or a run that leaves our digest still different from the header's, the sender's `followersSyncBackoff` (actor settings JSON) records that digest for 6 hours, and the same digest queues no job until then; a new digest is not held back.
  - **Multi-domain limit:** the partial collection is filtered by the signer's host, so a header is acted on only when it arrived on the federation signer's domain; follows by actors on other served domains are not synchronized.
- **An inbound `Move` is Mastodon's account migration, accepted at the shared and the per-user inbox
  (it is no longer an accepted-and-ignored type).** `actor` and `object` must both be the HTTP
  signer (the origin account) and `target` the new account; anything else is dropped with 202.
  - `MoveActorJob` takes a per-origin 7-day cooldown (Mastodon's `move_in_progress`, kept in the
    actor's settings JSON and released when verification fails), refuses a suspended or deleted
    target (a local target's aliases are verified from its stored row without network fetch; a
    remote target is re-fetched, signed when a federation signing actor is configured) and requires
    its `alsoKnownAs` to contain the origin before it records the origin's `movedTo` (which the
    Mastodon Account entity then exposes as `moved`). It then queues one `MoveFollowerJob` per
    accepted local follower.
  - It skips (and keeps the origin follow for) a target that became unavailable, or a follower and
    target that block each other or where the follower blocks the target's domain. Otherwise it
    follows the target with the same options, moves the follower's lists to the target and unfollows
    the origin.
  - Local followers are repointed onto a local target directly without network Follow: an unsilenced
    local follower is Accepted directly (`follow` notification), while a silenced local follower
    gets a follow request (`Requested` + `follow_request` notification, as Mastodon's
    `FollowService`); the Undo is still sent to the remote origin.
  - A Requested follow it made itself is sent again, never duplicated; if the follower already
    follows or requested the target (Requested or Accepted), only the options are copied, the target
    is added to their lists and the origin follow stays. A failed verification releases the 7-day
    cooldown, so the limit applies to verified moves. The queue does not dedupe job ids on every
    backend, so the follower job guards itself with a deterministic follow id.
  - Account notes, mutes (notifications flag and end time kept) and blocks (federated only for
    remote targets via `SendBlockJob`, deterministic uri; not federated for a local target) are
    carried over by `MoveRelationshipsJob` with Mastodon's skip rules and note texts, even if the
    target has itself moved; on resume, `SendBlockJob` is re-published with the deterministic id for
    remote targets (deduplicating queues drop it and receivers treat duplicate blocks with the same
    uri as no-ops). Details in
    [architecture.md](architecture.md#agents-actor-profile-deletion-federation).
- **Outgoing account migration is this server's own API,
  `/api/v1/accounts/migration` (`GET`, `POST`, `DELETE`), not a Mastodon
  endpoint.** Mastodon does it from its settings forms
  (`Settings::MigrationsController` for a move, `Settings::Migration::RedirectsController`
  for a redirect), so there is no REST shape to match. The rules follow
  Mastodon: a 30-day cooldown between moves
  (`AccountMigration::COOLDOWN_PERIOD`), an alias on the new account required
  for a move only, the current password (or the current username for a
  passwordless account) as the challenge, and `MoveService`'s steps (the Move
  activity to the remote followers, the remote accounts that block the origin and
  every accepted relay, follower rewiring, then notes, blocks and mutes carried
  over). Differences: the cooldown answers 429 with `cooldownUntil`; the move
  row and `movedTo` are written in one locked transaction, then `Update(Person)`
  goes out and the Move is queued, so a queue failure answers 503 and keeps the
  move, and retrying the same request publishes the same job and completes it
  (only until the job is queued: a repeat of a started move is 422, and a move
  repeated after a `DELETE` and a redirect is 429, so a cancelled move is never
  sent again); a move whose start failed (503) and was never retried keeps
  `movedTo` and still counts toward the 30-day cooldown, as Mastodon's cooldown
  counts every recorded migration (`DELETE` clears the pointer, not the
  cooldown, and does not stop a move already started: the fan-out and the
  follower rewiring complete, as Mastodon never stops a performed move; a
  `DELETE` that lands between the job's publish and the start being recorded
  can still let the start run); a redirect to the account `movedTo` already names
  is 422 `Already moved to this account`, even for two concurrent requests; an unreachable target is 502, a server with no federation signing
  actor to fetch with is 500, and a reachable target without the alias is 422;
  one Move goes to each remote shared inbox across all continuations; and
  Settings → Moving (`/settings/moving`) is the web UI for it. Details in
  [architecture.md](architecture.md#agents-actor-profile-deletion-federation).
- **Handle rename in place is this server's own API, `/api/v1/accounts/handle`
  (`GET`, `POST`), not a Mastodon endpoint.** Mastodon has no REST rename: a
  local account's handle is immutable there, and a remote account's rename is
  applied when an `Update(Person)` arrives, verified against WebFinger
  (`extract_username_and_domain!` + `check_webfinger!`) — see the remote-rename
  bullet below. `GET` (and the POST 200 body) returns
  `{ actorId, username, domain, acct, history, cooldownUntil, domains }`:
  the current handle, the ledger history (current row first, then replaced
  newest-first), the running rename cooldown as ISO or null, and the domains
  the account may still rename onto (the actor-domain choices filtered through
  the account's sign-up filter, plus the current domain always). POST takes
  `{ username, domain?, password?, currentUsername?, actorId? }` and
  re-authenticates like Mastodon's migration form: the current password, or
  the CURRENT username for a passwordless account (`currentUsername` holds the
  old name; `username` is the new one, validated by `localUsernameSchema`; the
  optional `domain` goes through the actor-domain pipeline, else 400 `Domain
is not allowed` — except a target that IS the actor's current domain,
  case-insensitively, whether sent or defaulted, which skips the pipeline:
  the handle already lives there, so a later-narrowed `allowActorDomains` or
  sign-up filter cannot strand a plain username change). The rename costs the actor nothing it keeps: the ActivityPub
  id and every id-derived URL stay, `Update(Person)` goes out, old handles
  keep resolving and stay reserved forever. Status codes: 200; 400 for
  unparseable JSON or a disallowed domain; 403 for the federation signing
  actor; 404 for a missing record; 409 for an `actorId` that is not the
  session actor's; 422 `{ error }` for an invalid request or username, `Nothing
to change` (a case-only rename included), `Username already exists`, `This
profile cannot be renamed` (either side of a legacy case pair), the moved error, and
  `This account is not available` (suspended or
  deleting); 429 `{ error, cooldownUntil }` inside the 30-day rename cooldown,
  which is measured from the actor's own handle history and is separate from
  the Move cooldown. Details in
  [architecture.md](architecture.md#agents-actor-profile-deletion-federation).
- **Mastodon renames a remote account only through WebFinger, and our answers
  satisfy its `check_webfinger!` in both directions.** When Mastodon fetches a
  renamed actor's Person, it reads the FEP-2c59 `webfinger` property (which
  this server emits for every local actor, with the `https://purl.archive.org/socialweb/webfinger`
  context URL) and checks `acct:<claimed>` on that domain: our WebFinger
  answers the current handle with the same handle as `subject` and a `self`
  link whose href is the immutable actor id verbatim (Mastodon's direct-match
  branch), and answers a historical handle with 200, the CURRENT handle as
  `subject` (Mastodon's one-hop subject-redirect branch) and the same
  immutable `self` href — so a peer that learned the old handle still confirms
  the rename onto this actor id, and one that checks the new handle confirms
  it directly. Inbound, this server applies a remote rename the same way (see
  [architecture.md](architecture.md#agents-actor-profile-deletion-federation)):
  an unconfirmed claim aborts the refresh.
- **One account can no longer hold two actors whose usernames differ only by
  case on the same domain.** The handle ledger's unique `(lower(username),
domain)` index and the ledger arm of `isUsernameExists` fold casing at every
  mint and rename, so the case-colliding pair the `actors` unique index never
  refused (deliberately: it could not build on instances that already held
  one, see the Actor Usernames section below) can no longer be created through
  any account-facing path.
- **A moved account takes no new followers, and a moved target cannot be
  followed.** An inbound `Follow` to a local account with `movedTo` set is
  answered with `Reject` and creates nothing, like Mastodon's
  `reject_follow_request!`; `POST /api/v1/accounts/:id/follow` answers 403
  `Target account has moved` (the bulk import reports `Account has moved`) for a
  moved local or remote target, where Mastodon's `FollowService` raises
  `NotPermittedError`. `POST /api/v1/follow_requests/:id/authorize` from a
  moved account is 422 `This account has moved` (`reject` stays allowed). An
  existing follow can still have its preferences updated. Unfollowing an
  existing target is allowed even after that target moves.
- **Posting and editing from a moved account gets 422 `This account has moved`.**
  The check covers `POST /api/v1/statuses` (polls, replies and scheduled posts
  included), reblogs, the edit `PUT /api/v1/statuses/:id`, and
  `PUT /api/v1/statuses/:id/interaction_policy` (it rewrites the note and
  re-federates it). `DELETE` on the migration route clears the pointer and lifts the
  posting restriction; a due scheduled status is held while the account is
  moved. `DELETE` requeues already-due statuses only when it observed `movedTo`
  set before clearing it, with deterministic queue IDs scoped to the latest
  migration. A redirect set again during the replay scan cancels that replay;
  the next `DELETE`, scoped to the new migration, replays those posts. A later
  `DELETE` with no current redirect does not replay them, including after a
  partial queue failure, so `PUT /api/v1/scheduled_statuses/:id` is the
  recovery path for due posts a partial queue failure left unpublished: it
  requeues a post, and its minimum-ahead check (with the delayed-job queue
  check above) is the only gate. Other API
  actions retain their ordinary permissions: follow-request rejection, status
  deletion, favourites, bookmarks, poll votes, reactions, quote revocation,
  following an account that has not moved, unfollowing even a moved target,
  media, lists, filters, reports, mutes, blocks, notes, pins, tags,
  endorsements, gallery and albums, fitness uploads and retries, settings,
  exports, account deletion, and reads. A fitness import can still keep a
  backing status for its activity without inserting a timeline post, notifying
  followers or federating a new post while the author is moved. These posting
  and follow-request refusals are explicit here. Mastodon's API base skips the
  inherited `require_functional!` gate except in limited federation mode, and
  its `require_user!` checks `User#nonfunctional_reason`, which does not include
  a moved account. Its signed-in web path checks `User#functional?`, which does
  exclude moved accounts; individual Mastodon API actions can have their own
  checks.
- **A failed verification against a stored remote key triggers one throttled refresh.** When `ActivityPubVerifyGuard` cannot verify a request with the key it holds (non-empty), it calls `refreshSenderPublicKeyDetails`, which re-fetches the `keyId` through `fetchSenderPublicKeyDetails` (3 s, no retries, no cross-host redirects, owner-validated) and returns the key only if its owner equals the stored owner and the key differs. It never refreshes a local actor, a key with no stored row, or a row updated within 5 minutes, and records the attempt per owner before fetching (in memory, so a failing peer is throttled too). The happy path makes no network call. Only a key that came from the stored actor row is refreshed (a key just fetched, such as a path-based GoToSocial key, is already fresh). The attempt map is capped; when full it drops only entries outside the window and otherwise refuses to refresh. The stored key is replaced (`persistRefreshedSenderPublicKey`) only after this very request verifies with the fresh key, and only when that key is the actor's default key (the single key, or the array's `#main-key`/first entry): a request signed with another key of a multi-key actor is accepted but leaves the stored default key alone. A failed write is logged and the verified request continues. It deliberately does not call `recordActorIfNeeded`: that is a slow, multi-fetch path, wrong for an unauthenticated inbox request.
- **Do not change `http://schema.org#` to `https`.** Mastodon maps the `schema` prefix to the non-standard `http://schema.org#` base in actor `@context`; the canonical context must use the same IRI so profile fields (`PropertyValue`/`value`) compact correctly.
- **Account `fields[].verified_at` is the time `VerifyProfileLinksJob` saw the field's page link
  back with `rel="me"`, or `null`; `source.fields` carries the same value.** It follows Mastodon's
  `VerifyLinkService` (single https URL values only, as `Account::Field`'s `ACCEPTED_SCHEMES =
%w(https)`, so an `http://` value is not verified there either and shows no status; an `<a>` or
  `<link>` with the `me` rel token and an `href` equal, case-insensitively, to the profile URL — the
  current one or, after an in-place rename, any replaced handle's (`/api/v1/accounts/handle`) — and
  its `requires_verification?` re-queue of an unverified link on every save.
  - Deviations: the page is fetched through `safeRemoteFetch` (HTTPS only, SSRF guard, 1 MiB, HTML
    only, two redirects, 5 s connect + 5 s read per hop, so about 30 s per link at most); **the
    actor id is also accepted as a link-back target**, where Mastodon matches only
    `url_for(account)`; a remote actor's profile URL is derived as `https://<domain>/@<username>`
    because its own `url` is not stored; at most four fields are checked; and a verified link is not
    checked again until its value changes.
  - The job stamps `linksCheckedAt` in the actor's settings on every run (internal, never federated,
    not in the API), and a remote profile render queues a check only when that stamp is older than 1
    hour (changed values) or 3 days (unchanged unverified values); local saves and real refreshes
    always queue.
  - The time is never federated: the `PropertyValue` attachments carry no verification, and each
    server verifies for itself.
- Compaction emits the public collection as the compact alias `as:Public`; `toRecipientArray` canonicalises it back to the full ActivityStreams Public IRI when coercing recipients for persistence so stored recipients have one canonical form. JSON-LD blank-node ids (`_:b0`) are document-local artifacts and are rejected by `extractActivityPubId`/`normalizeActivityPubUri` — they are never valid resolvable ActivityPub ids.
- **Read a collection's items through `toCollectionItems` (`lib/activities/orderedCollection.ts`), never by iterating `items`/`orderedItems` directly.** Compaction collapses a one-element array into the bare value, so a replies page holding exactly one reply reaches the reader as that reply — an embedded object, or a string id ref — and `for…of` throws on the object (failing the whole thread fetch) and walks the string one character at a time. `orderedItems` keeps its array under a conformant processor (the ActivityStreams context declares it `@container: @list`), but a remote is free to serve a bare value there too, so the raw outbox readers normalise it the same way. `fetchRemoteStatusJob`'s replies walk, `getActorPosts`, `followTimelineBackfillJob` and `getActorCollections` (for a collection root that inlines its `orderedItems`) all go through it; `remoteFollowCollection` deliberately reports a non-array page as `unavailable` instead.
- **Every non-Mastodon dialect this instance must read has a fixture in `lib/stub/fediverse/`, and a change to inbound parsing runs against all of them.** The corpus holds actor, object, activity and collection payloads in the shapes Misskey, Lemmy, PeerTube, Pixelfed, Pleroma/Akkoma, GoToSocial, Funkwhale and Mobilizon put on the wire (hosts rewritten to `<software>.test`, `gts.test` for GoToSocial); `mockFediverseRequests` serves each document at its own `id`, plus WebFinger for every fixture actor. Three suites push them through the real code: `app/api/inbox/fediverseInterop.test.ts` (shared inbox → `getJobMessage` → the job, and follows and blocks, on a real database), `app/api/users/[username]/inbox/fediverseInterop.test.ts` (Follow, Like and reactions at the personal inbox) and `lib/activities/fediverseInterop.test.ts` (actor recording, `getRemoteStatus`, outboxes, reply-thread crawls). When a federation bug comes from a dialect, add or extend that server's fixture with the shape that broke rather than writing a one-off payload into a unit test, so every path sees it. The corpus is what caught these, each pinned there:
  - **An `Announce` need not carry `published`.** Lemmy communities and PeerTube channels omit it, and with it required every boost they sent — the only way a community or channel follower sees anything — was dropped as malformed.
  - **A FEP-1b12 group announces the author's `Create`, not the post.** `normalizeActivityPubAnnounce` reads the boosted object from an embedded `Create`'s `object` (id only; the post is still fetched from its origin). Any other announced activity is routed by `getJobMessage` as the bullet on community Announces below describes, so a relayed vote (`Announce(Like)`) stores nothing.
  - **PeerTube attributes a video to the account and its channel.** `bindObjectToSender` in `getJobMessage` accepts it signed by the account (see the bullet on it below).
  - **Media attachments may be typed `Image`/`Video`/`Audio`, not `Document`** (Pixelfed, Friendica). `getAttachments` reads them as the `Document` they describe; the Pixelfed fixture pins it end to end.
- **Audio and Event objects are stored as Notes, as Mastodon does for its `CONVERTED_TYPES`.** Funkwhale sends tracks as `Audio`, Mobilizon and Gancio send `Event`; `getJobMessage`'s `NOTE_TYPES`, `BaseNote`, the create/update note jobs and `fetchQuoteTargetForCreate` accept both. An `Audio` stores its playable rendition (the `audio/*` Link, whose type Funkwhale writes as `mimeType`) as an audio attachment and takes the `text/html` Link as the status url (`getStatusUrl`); an `Event` has no attachment, and `getContent` puts its `startTime` and location name (string, `{ name }` or the first of an array) between the title and the description. `normalizeActivityPubContent` keeps an Audio's `url` array whole, as for Video.
- **Article and Page `name` is rendered as a bold title paragraph, as for Video, Audio and Event.** Lemmy (Page) and WriteFreely/Plume/WordPress (Article) send the title only in `name`; `getContent` prepends `<p><strong>name</strong></p>` and, when the object has no body, adds a link to its `url`. Mastodon renders converted types as title plus link; we keep the body. `summary` is the content warning for every type, as in Mastodon, and the serializer reports `sensitive` when a summary is present.
- **Forwarded ActivityPub deliveries (ActivityPub §7.1.2 inbox forwarding) pass the signature guard with `forwarded: true` instead of 403 `sender_actor_mismatch`.** Because the payload is signed by the forwarding server rather than the document's author, it cannot be trusted directly. Forwarded `Create`, `Update`, and `Delete` activities route to `ProcessForwardedActivityJob` (`names.ts:PROCESS_FORWARDED_ACTIVITY_JOB_NAME`) to verify and re-fetch the object from the author's origin server before executing side effects; all other forwarded activity types (`Follow`, `Accept`, `Reject`, `Like`, `Undo`) lack an origin verification path and are acknowledged with `202 Accepted` and dropped without side effects.
- **A `Block` counts only when its `id` is on the blocking actor's origin** (`applyRemoteBlock`).
- **A community (`Group`) Announce that wraps a whole activity is treated as a forwarded activity.** Lemmy, Mbin and Kbin relay a member's `Update`, `Delete` and votes as `Announce(<activity>)` signed by the group, so the inner activity's author never signed it. `getJobMessage` checks the Announce actor against the signer as usual, then hands a wrapped `Update`/`Delete` to `getForwardedJobMessage`, i.e. `ProcessForwardedActivityJob`'s origin re-fetch, with no `verifiedSenderActorId`, provided the inner activity's `id` is on the inner actor's origin (the re-fetch job dedups on that id, so a foreign id would let a signer pre-empt another server's real activity); any other wrapped type (`Like`, `Dislike`, `Undo`, ...) is dropped rather than being boosted by the activity's own id. A wrapped `Create` stays on the ordinary boost path.
- **A `Delete` whose `object` is a bare string is an account delete when it is the verified sender, and otherwise a status delete when it names a stored status.** Pleroma/Akkoma, GoToSocial and Lemmy delete posts this way. As in Mastodon, `deleteObjectJob` checks the id against the verified sender first; any other id is looked up as a status, and that delete is scoped to the verified sender exactly as a Tombstone delete is, so naming someone else's status deletes nothing and never falls back to an actor delete. When no status can be read for the id, the sender-scoped delete still runs, so an orphan boost row of the sender (its boosted original gone) is removed as before; the span then carries `objectNotFound`, and `senderMismatch` only when a stored status belongs to someone else or an Announce's actor is not the sender.
- **A `Delete` may also embed the whole object, of any type.** Like Mastodon (`value_or_id`), `deleteObjectJob` reads only the embedded object's string `id` and handles it exactly like the bare-string id above, in the same order: an id equal to the verified sender deletes that account, and any other id that names a stored status deletes the status (scoped to the verified sender, so naming someone else's status deletes nothing). This holds for a full `Note`/`Page`, an actor, a `Tombstone` (a Tombstone naming the sender's own id deletes the account), or a type we do not know (BookWyrm's `Review`); there is no type allow-list. Two refusals: an embedded `Announce` never takes this path (an `Undo(Announce)` is routed to this job and must never delete an account or a status by id), and a message without `verifiedSenderActorId` (only legacy queued messages) neither deletes an account nor runs an unscoped status delete for an embedded object; bare-string ids and Tombstones from such messages keep their previous behaviour.
- **Tags are parsed leniently, and one bad tag never rejects a Note.** A `Hashtag` needs only a
  `name` (Misskey and Pleroma/Akkoma omit the `#` or the `href`). The stored name always gets its
  `#`, and the `href` is stored only when it is an http(s) URL, otherwise empty. An `Emoji` need not
  carry `updated`.
  - Hashtag names are normalised and validated like Mastodon (`HashtagNormalizer` and
    `Tag::HASHTAG_NAME_RE`, ported in `lib/utils/text/mastodonHashtag.ts`, the one grammar every
    reader of a hashtag uses): leading `#` characters are stripped, the name is composed (NFC), and
    every character that is not alphabetic, a decimal digit, a Thai mark (U+0E47–U+0E4E) or a
    separator (`_`, `·`, `・`, ZWNJ) is removed. A decomposed `café` is therefore stored as `café`,
    while a mark with no composed form goes, as in Mastodon's display name: `हिन्दी` becomes
    `हिनदी`, `foo-bar` becomes `foobar` and `x²` becomes `x`. What remains must be word characters
    and separators, with the same shape rule as Mastodon: `1_1` and `foo_` are valid, and only `·`,
    `・` and ZWNJ cannot end a name (Persian `می‌خواهم` is accepted; `foo·`, `12_` and `_` are not). The
    check runs as a single linear pass instead of Mastodon's backtracking regex, and like Mastodon it
    is applied to the name and to its folded form (NFKC plus lowercase of the raw name, with invalid
    characters stripped afterwards), so a name such as `abcŀ`, which folds to `abcl·`, is skipped.
    The equivalence with Mastodon holds per Unicode version: Node's Unicode tables may be newer than
    those of Mastodon's Ruby, so a character that is newly assigned or newly alphabetic can be
    accepted here before Mastodon accepts it.
  - **A hashtag typed here follows the same grammar.** `getHashtags` takes a post's hashtags from
    the Markdown renderer (`readHashtags` in `convertMarkdownText.ts`), so the stored tags are the
    ones the text links: none in code, in a link's label or in a URL's fragment. A tag starts a run
    of text or follows whitespace, `>` or a link, which is narrower than Mastodon (it also takes
    `(#tag)` and a tag after an emoji). It ends where the grammar does: before punctuation, an emoji
    or `。`. The name is stored composed and otherwise as typed, so `#हिन्दी` keeps its marks.
  - **One key per hashtag** (`normalizeHashtagSearchName`): NFKC and lowercase, then the invalid
    characters removed. Tag rows (`tags.nameNormalized`), counters, search, trends, followed and
    featured tags and the tag page all use it, so `Eisvögel` typed composed, decomposed or in
    capitals is one tag, and so are `ｆｏｏ` and `foo`. An ASCII name is only lowercased. A row stored
    before the key folded a name (full-width letters, half-width kana, `İ`) keeps the key it has
    until its post is stored again, so the folded name's page, counter and search do not include it.
  - **Deliberate divergence:** unlike Mastodon the key has no ASCII folding, so `Café` and `cafe`
    stay distinct tags, and `x²` becomes `x` rather than Mastodon's `x2`.
  - **Tag addresses are percent-encoded** (`getHashtagUrl`), in the stored `value`, the rendered
    link and the ActivityPub `Hashtag` `href`. An address longer than the column (255 characters,
    about 25 Thai or Japanese letters) is stored empty and built from the name where it is
    needed: `getMentionFromTag` for a local post, on that post's own domain, and the API's `tags[].url`.
  - A name that fails this is skipped, as is any tag whose name or value exceeds 255 characters (the
    Postgres column width). Each tag is stored on its own, so one that fails is logged and skipped.
  - Create(Note), Update(Note) and Create(Question) share this code and the same counter rule,
    `isPubliclyAddressed` (the one Delete uses): hashtag counters move only for posts addressed to
    the public collection.
  - An inbound `Update(Note)` replaces a remote post's emoji, hashtag and mention tags with the
    Update's `tag` set (as Mastodon does), planning and validating the new set before the old rows
    are removed, moves each hashtag counter by the difference between the new set and the previous
    rows (counted per stored row, as Delete does; the previous set is read from the raw stored
    names, so a legacy name the current rule would reject is still decremented), and best-effort
    notifies local accounts newly mentioned by the edit (`notifyRemoteMention` — mention-only,
    never reply, applying blocks, mutes and notification policy with push and email alerts, and
    skipping accounts already mentioned before the Update, accounts that cannot read the status,
    the parent's author (covered by the reply notification) and accounts already holding a
    `mention:<statusId>` notification). An `Update(Question)` does not touch tags.
  - **Known gap:** the tag resync (delete the old rows, insert the new ones, move the counters) is
    not one transaction, because the database facade has no transaction helper to wrap it, so a
    crash part-way leaves the edit half applied until the next Update.
- **`content` is HTML unless the object says `mediaType: text/markdown`.** PeerTube sends markdown that way; `getContent` renders it with `renderRemoteMarkdown` (everything escaped, paragraphs, `<br>`, http(s) links only; bounded patterns, no markdown dependency) before the usual sanitising. `source` is a fallback when `content` is absent, for markdown or plain text, never Misskey's MFM. Both the markdown rendering and the `source` fallback are deliberate additions beyond Mastodon, which only reads `content`.
- **The public collection is recognised in all three spellings** (`https://www.w3.org/ns/activitystreams#Public`, `as:Public`, `Public`) by `getVisibility`. Inbound recipients are canonicalised on ingest: `toRecipientArray` maps both short spellings to the full IRI, so the SQL public checks (`PUBLIC_ACTIVITY_RECIPIENTS`: the full IRI and `as:Public`) and the hashtag counters on delete see one form. Rows stored with a bare `Public` before the ingest canonicalisation are not matched by the SQL checks and need no migration. Reads that go through `getVisibility` treat them as public and the API labels them public, matching what the sender meant, while SQL-side filters keep the old handling; no hashtag counter moves for them: Create, Update and Delete all decide counters with `isPubliclyAddressed`, which does not match the bare term. `getVisibility` also takes the author's stored followers URL (`actor.followersUrl`) so a collection that does not end in `/followers` (Friendica's `/followers/<nick>`) counts as followers-only; a recipient ending in `/followers` counts too, whoever's collection it is. Every visibility decision about a status whose author is known passes it — through `getStatusVisibility(status)`, and in SQL through the author's `actors.settings` `followersUrl`: the API and web UI visibility labels, `isDirectStatus` and the direct-conversation sync (so such a post no longer lands in Conversations; rows synced before this rule are not re-evaluated), `lastStatusAt` on create and on delete, reply inheritance, quote policy, pinning and fitness route access. The stored URL is trusted only when the author could own it (`getTrustedFollowersUrl`): on the author's own origin and not the author's own id, checked when the actor is stored (an untrusted value is stored as `<actor id>/followers`, so a refresh also repairs a row stored before the check) and again when it is read, as Mastodon's `valid_collection_uri` does — otherwise a remote actor could name a local user's id as its `followers` and turn its direct messages to that user, and the user's inherited reply, into followers-only ones. Fan-out (`getLocalActorsFromFollowerUrl`) applies the same check, so such a row cannot pull statuses addressed to that user into the timelines of the remote actor's local followers. The SQL readability filters (`potentiallyReadable`, `listEligible`, the search documents, the `lastStatusAt` recompute) read the stored value without the read-side check (the single-status check `canActorReadStatus` applies it); through a row stored before the check they can only widen the remote author's OWN posts to its followers, and the row heals on its next refresh. Outbound delivery and forwarding (`statusDelivery.ts`, `forwardingDelivery.ts`) still use the `/followers` suffix alone (there it only skips collections before recipient actors are looked up; a collection the suffix misses, such as a Friendica `/followers/<nick>` in a remote quoting note's audience, gets one policy-checked, instance-signed GET and is then dropped because it is not an actor); `mergeAudienceIntoCc` does too, having no author in scope.
- **Inbound `audience` (FEP-1b12) is folded into `cc`** by `normalizeActivityPubContent` when it is not already in `to`/`cc`, so a post keeps the community it was written for on its stored recipients. It must never change visibility, so an `audience` naming the public collection (either spelling) or a followers collection is ignored rather than folded.
- **An inbox takes the activity's `actor` from the RAW body the signature guard verified, never from the compacted document.** Compaction expands under the sender's own `@context`, so an inline `{ "actor": null }` plus an `https://www.w3.org/ns/activitystreams#actor` property compacts to a different `actor` than the one the guard bound to the signer. Both inboxes overwrite the compacted `actor` with `extractActivityPubId(activityBody.actor)` — the shared inbox inline, the per-user inbox through `compactWithVerifiedActor` on all three of its compaction paths (forwarded, relay handshake, and the main dispatch).
- **An inbound Create/Update binds its object to the signer through `bindObjectToSender` (`app/api/inbox/getJobMessage.ts`), and direct inbox activities are origin-bound.** `getJobMessage` requires `activity.id` to share the verified signer's origin (`isSameActivityPubOrigin`), so a remote signer cannot pre-empt another server's job deduplication key or mint an `Announce` under a foreign or local id (while a boosted `object` may still live on another host). `getForwardedJobMessage` applies the same origin binding between a forwarded activity's `id` and its claimed `actor`. For Create and Update, `bindObjectToSender` requires `object.id` to share the signer's origin (`isSameActivityPubOrigin`), while the signer only has to be ONE of the `attributedTo` authors: PeerTube attributes a `Video` to the uploading account (a `Person`) AND its channel (a `Group`) and signs with the account, so requiring every author to equal the signer dropped every PeerTube upload. Two limits keep the relaxation from widening spoofing: every co-author must share the signer's origin (`isSameActivityPubOrigin`), so a sender cannot list a third party's actor, and any object-level `actor` must still be the signer itself. The job receives a copy whose `attributedTo` is pinned to the signer's own entry, because `normalizeActivityPubContent` stores the FIRST id of an array — without the pin, a `[channel, account]` ordering would store the channel as the author. As defence in depth, `createNoteJob`, `createPollJob` and `createAnnounceJob` refuse cross-origin and local-domain (`isLocalDomain`) ids before writing, and `getActorStatusFromPathSegment` and `resolveStatusFromPath` scope their stored-status fallbacks to the path actor. Pinned on both sides by the origin-binding, multi-author and PeerTube cases in `app/api/inbox/getJobMessage.test.ts`, the job tests, `statusLookupQueries.test.ts` and `resolveStatusFromPath.test.ts`.

#### Interoperability quirks

Deliberate deviations from standard web best practices that Fediverse interoperability requires:

- **An inbound `Update(Note)` replaces a remote post's attachments.** `updateNoteJob` compares the Update's attachment URLs, in order, with the post's stored remote attachments and, when they differ, replaces them in one transaction (`buildRemoteAttachments` in `lib/jobs/noteAttachments.ts`, then `replaceRemoteAttachmentsForStatus`), as Mastodon does, so a failure leaves the old rows and no reader sees the post without its media. Each new row's `createdAt` is `published` plus its position in the note's full attachment list, the same rule the Create used, so the order holds against the fitness rows the Update keeps. Only rows the note brought (no `mediaId`, not a fitness file) are replaced, and a local status is never touched. **An Update for a local post is not applied at all**: when a local account follows a local author our own inbox is one of the follower inboxes, so the author's Update comes back, and `updateNoteJob` and `updatePollJob` return once the author check passes (`isLocalActor`); the action that made the edit has applied it, and applying it again would add a second revision or put older text or tallies back. Outbound, `sendNoteJob` and `sendUpdateNoteJob` apply **no** visibility or opt-in checks of their own — if a caller publishes to them, they federate — and because Mastodon synthesises a `Create` when it receives an `Update` for an unseen object younger than ~a day (`OBJECT_AGE_THRESHOLD` in Mastodon's `ActivityPub::Activity::Update`), sending an ungated `Update` (e.g. after attaching or editing media) publishes a status that deliberately stayed local or private.
- **Spreading `null` in object literals (e.g. `...(cond ? { ... } : null)`) is a deliberate, consistent no-op pattern** used to cleanly omit keys; do not replace it with `{}`.

<a id="agents-a-fetched-document-s-own-id-is-not-evidence"></a>
<a id="review-fetched-activitypub-document-ids"></a>

### A Fetched Document's Own `id` Is Not Evidence

`getNote` fetches a URL and returns whatever the body says; it does not check that the document's `id` is the id that was asked for (`getActorPerson` does — see the actor-document bullet below). So a fetched `id` is a **claim by whoever answered the request**, exactly as much as its `content` is — and the moment that claim resolves a database row, a remote server is choosing which of our rows a write lands on. The sink is a bare `where('id', ?)` with no ownership, locality or type filter — as in `updatePoll` and `createAnnounce`.

**There are two different questions here and they take two different guards. Do not unify them.**

- **"Did I get back the document I asked for?" — exact id, normalized.** `lib/services/polls/syncRemotePoll.ts` fetches `status.id`, which is the origin's OWN canonical id, stored from its own earlier document. There is no third party and no aliasing: ask an origin for its canonical id and it answers with that id. A different id means it is describing a different object, so the sync is refused through the existing `failedPollSyncsAt` cooldown. `normalizeActivityPubUri` on both sides absorbs the serialization noise the URL parser itself removes: scheme/host case, an explicit default port, dot segments, IDNA host mapping, a backslash in the path, an empty path gaining its `/`, and characters the parser must percent-ENCODE (a non-ASCII username in a path). Do not read that as a closed list — state the rule, not the inventory, and check the parser before relying on a specific fold. Two it does **not** do: it never percent-DECODEs (`%7E` and `~` still differ), and it does not fold a trailing slash on a non-empty path (only the bare-origin case gains one). The write additionally uses `statusId: status.id`, never `question.id` — that is what actually closes the vulnerability, so the guard's tightness is defence in depth and refusing too much only costs stale tallies plus a warn.
- **"Is this document allowed to name that id?" — same ORIGIN, via `isSameActivityPubOrigin`.**
  `lib/jobs/createAnnounceJob.ts` compares the fetched note's `id` against the Announce's own
  `object`, and `object` was chosen by a **third party** — the announcer — who may legitimately name
  a same-origin alias.
  - **An exact match here is a real interop regression, not merely a stricter rule:** a server may
    canonicalise a URL within its own origin, and this instance's own `proxy.ts` does exactly that,
    answering `/@user/<id>` under an ActivityPub `Accept` header with a document whose `id` is
    `/users/<user>/statuses/<n>`. Mastodon behaves the same way, and `getNote` follows same-host
    redirects. Cross-origin is the entire attack, because a server can already serve whatever it
    likes at any id it owns.
  - Similarly, on-demand quote fetching in `fetchQuoteTargetForCreate`
    (`lib/services/quotes/fetchQuoteTargetForCreate.ts`) enforces same-origin between the requested
    quoted status URL and the fetched note's `id` (`isSameActivityPubOrigin(fetchedNote.id,
quotedStatusId)`), and also binds attribution by requiring that `attributedTo` shares the same
    origin (`isSameActivityPubOrigin(fetchedNote.attributedTo, fetchedNote.id)`), closing the
    attribution hole for quotes before storing via `createNoteJob`/`createPollJob` with
    `skipQuoteResolution: true`.
  - `fetchRemoteStatusJob` (the status page's on-demand fetch and the thread backfill) applies the
    same pair to every note it stores — the requested note, each parent it fetches and each reply —
    against the URL that actually served it: the page a reply was inlined in, or the reply's own
    URL when it was fetched separately. When the requested status is already stored, the document re-fetched to walk its
    replies must pass the same pair and name the stored status's own id, or its replies are not
    walked. The requested note is gated before `normalizeActivityPubContent` runs, so, like
    `dispatchCreateNoteOrPollJob` below, it checks the `extractActivityPubId` author rather than the
    raw `attributedTo`, which may still be an embedded actor object or a PeerTube-style array.
  - The inbound-quote resolver `resolveInboundQuotedStatus`
    (`lib/services/quotes/persistInboundQuoteEdge.ts`) binds attribution the same way after its
    exact-id check, and gates the fetch on `isLocalFederationDomain`/`canFederateWithDomain` BEFORE
    sending it — the quoted id is the remote sender's choice, so checking policy only when the
    result is stored still lets a sender aim instance-signed requests at a blocked host.
- **A URL a remote document names passes federation policy before it is fetched, not just the document's own host.** A caller vets the actor or document it asked for; the URLs inside it can name any host. So the signed fetches of a collection root or page from an actor document (`getActorCollections`, `fetchCollectionRoot`, behind profile counts, remote follower lists, outbox posts and timeline backfill), an outbox Announce's object and an Atom feed entry (`getActorPosts`, `getActorPostsFromAtomFeed`) check a URL off the actor's own origin with `isFederatedUrlForActor`, which answers through `isFederatedRedirect` and so reads an undecidable policy as a refusal (these are read-only renders and backfills that skip the item); the collection and Atom fetches also pass `isFederatedRedirect` as their redirect policy, so the checked host cannot hand the request to a refused one. A boosted note fetched from an outbox must name an author on its own origin, and a boosted note's author is fetched only when that host passes the same check. The queued `createAnnounceJob` and `createRelayAnnounceJob` check the announced object, and `verifyQuoteInstrument` the quote-request instrument, with `canFederateWithDomain` before any write, so an undecidable policy throws and the queue retries. The `QuoteAuthorization` stamp fetch in `verifyRemoteQuote` checks the stamp's host too and reads an undecidable policy as a refusal, because the note row is already written (or it runs inline in an inbox). A WebFinger lookup accepts a handle domain only when it is a bare host (`parseBareDomain` in `lib/utils/accountHandle.ts`: no userinfo, path, query, fragment, backslash, `%` or leading `http:`/`https:`, judged on the raw text as well as the parsed URL, one trailing slash allowed) and uses that one parsed host for the policy check, the stored-actor lookup and the request: `alice@evil.test://allowed.example` would otherwise be checked as `allowed.example` and sent to `evil.test`. `parseAccountTarget` answers such a handle as invalid, and `getWebfingerDocument` / `getWebfingerSelf` refuse it for every other caller. An outbox's inline Create must carry a note whose `id` and author are both on the actor's origin, and an Atom entry's note is kept only when its author is the actor itself (an entry may sit on another allowed host, which could otherwise name any account on the actor's origin), its `id` is on the entry URL's origin and it is public or unlisted. The Atom feed itself is fetched only from candidate URLs on the actor's origin (`${actor id}.atom` would name another host for an actor id that is a bare origin). A Pixelfed feed page URL is fetched only on the actor's origin, and a Pixelfed item whose `uri` or `url` is off that origin is dropped, and `resolveAnimationMetadata` (whose host comes from a status id or `url`) skips a host the policy refuses, without caching the answer. `sendQuoteRequestJob` takes a dereferenced quoted note's author only when it is on the note's own origin, which policy already allowed. The status-action fetch behind search hands out a fetched note only after every check on it passed, so a throw from the author-domain lookup can no longer leave search rendering it.
- **The URL a document is compared against is only evidence if that URL's host actually answered.** `safeRemoteFetch` follows redirects across hosts by default, so an open redirect on the claimed origin (a Mastodon reblog permalink is one) lets any other host serve a document that passes every same-origin check made against the REQUESTED URL — a forged quote target or forwarded Update, a forged Tombstone that confirms a forwarded Delete, a forged `QuoteAuthorization` stamp. Fetches that authenticate a document by where it came from therefore pass `allowCrossHostRedirects: false` to `request`/`safeRemoteFetch`, which refuses the hop (`ERR_CROSS_HOST_REDIRECT`, never retried) before the other host is contacted: `getNote` always does, as do the forwarded-Delete confirmation in `processForwardedActivityJob`, the stamp fetch in `verifyRemoteQuote`, `getActorPerson`'s re-fetch of a foreign-origin claimed id (through a policy function that always refuses, so the refused host can be logged), and the inbox sender-key fetch (and its owner re-fetch) in `getSenderPublicKey` — the one fetch that mints a verified sender, where a redirect would also let a host the domain-block check on the keyId never saw serve the key. Same-host redirects are still followed — that is the same authority. A new fetch whose response is trusted because of its origin must opt in too; do not instead compare the document against the final URL after the fact, because by then the other host has already been sent the request.
- **`isSameActivityPubOrigin` (`lib/utils/activitypub.ts`) fails CLOSED and is the shared spelling of a check five modules still carry inline** as `sameHost`/`sameAuthority` (`processForwardedActivityJob`, `verifyRemoteQuote`, `persistInboundQuoteEdge`, `handleQuoteRequest`, `handleQuoteResponse`); those copies should collapse onto it in the dedup pass. Failing closed matters more than it looks: a blank node, an empty string, an unparseable id **and a host-less URI** all match nothing, including themselves, so no pair of degenerate ids can ever compare equal the way two `normalizeActivityPubUri(null)` results would. The host-less case is the one a bare `.host` comparison gets wrong rather than throwing on — `urn:`, `did:`, `tag:` and `mailto:` ids all parse and report `host === ''` — so the helper is deliberately **stricter than the five inline copies on that input and no other**, which is what makes migrating them onto it safe rather than merely tidy. It compares the host and not the scheme, which is deliberate: scheme does not partition who controls an id space, and the port — which does — is already part of `host`.
- **A note's `url` is its identity on the surfaces that resolve a status by url, so a peer may only name a url on its own origin.** `fromNote` (`lib/types/domain/status.ts`) takes the note's `url` — the `text/html` Link for an Audio, the first http(s) entry of a `url` array, or the string itself — only when `isSameActivityPubOrigin(candidate, note.id)`; otherwise it stores `note.id`. Reply threading, parent backfill and search permalinks all look a status up by `url`, so a cross-origin url would let a note pre-empt another status and be served in its place. This is the same origin rule the rest of this section applies to a document naming an id, applied to a document naming a url that becomes one.
- **`getActorPerson` binds an actor document's `id` to the origin that served it, and nothing downstream may write a LOCAL actor row from fetched data.** Every caller keys actor rows, public keys and inboxes on `person.id`, and `getSenderPublicKey` trusts a stored row's key before fetching from origin — so a WebFinger target on `evil.example` that answered with `id: https://victim.example/users/alice` (or one of OUR ids) and its own key used to plant that key under the victim's id, after which it could sign inbox traffic as them; `getProfileData`'s refresh branch overwrote a local actor's `publicKey` the same way. A document served (after redirects — `RequestResult.url`) from the origin its `id` names is accepted as-is; a foreign-origin `id` is re-fetched ONCE from the id it claims, Mastodon-style, and accepted only when that origin serves the very same id (normalized). The claimed id passes `canFederateWithDomain` before that re-fetch, because the caller vetted only the URL it asked for (a caller handing it a user-supplied URL gates that URL's own host first: `resolveAccountTarget`, and `GET /api/v2/search` with `resolve=true` for an account URL it has no row for — the handle domain a profile URL may name is gated by `getWebfingerSelf` before its unsigned WebFinger request, and the returned id when the actor is recorded): when federation policy refuses the claimed host (blocked, suspended, or not allow-listed in allowlist mode), or no database is available to decide, `getActorPerson` returns `null` without contacting it, so an allowed host cannot point a signed GET at a blocked one. The id is parsed with `new URL` first and that one string is both checked and fetched. `normalizeDomain`, the parser behind `canFederateWithDomain`'s block and allow lookups, reads the host the way a fetcher does: it judges any value the URL parser reads as a web URL by that URL, and leaves case and IDNA mapping to the parser, so `https:/blocked.example/...`, `https:\\blocked.example/...` or a tab inside the scheme is judged as `blocked.example`, not as host `https` (a `://` test alone used to let such a spelling through every raw-string `canFederateWithDomain` check while the request went to `blocked.example`). `normalizeActorHost` (user-level domain blocks) and `getServedAuthority` (the local-domain exemption) make the same scheme decision through `withWebScheme` (`lib/utils/webScheme.ts`, import-free because `proxy.ts` reaches it through `lib/utils/host`), so a block or an exemption names the host the fetcher contacts; the re-fetch also refuses cross-host redirects, as no other host can confirm the id. The first fetch follows a cross-host redirect only onto a host `canFederateWithDomain` allows (and none when no database is available): `allowCrossHostRedirects` takes a per-hop function for this, called with each cross-host hop's URL before that host is contacted, so an allowed host cannot redirect the lookup to a blocked one and have its actor returned. That keeps split-domain deployments (WebFinger `self` on `llun.dev`, actor on `social.llun.dev`) working while making the returned document always the claimed origin's own. `getProfileData` additionally skips `updateActor`/`createActor`/`setActorCounters` when the row at `person.id` has a `privateKey` or an `account`, mirroring `recordActorIfNeeded`'s "Don't update local actor".
- **In `createAnnounceJob` the guard sits BEFORE the `createNoteJob`/`createPollJob` dispatch, not merely before the fallback lookup.** Placed after it, a document claiming an id we were never pointed at is still _persisted_ — a status planted on another server's id space, attributed to whatever `attributedTo` claims. Pinned by `stores nothing when the fetched object claims an unstored id on another host`, which is the only test that moves when the guard is relocated.
- **The second `getStatus` arm in `createAnnounceJob` stays.** `getStatus` does not normalize and the child jobs persist under the FETCHED spelling, so when the Announce named an alias the `object` lookup misses a row that was just written; that arm resolves it, and the origin guard is what keeps it from reaching another host.
- **Where the id resolves a row someone else owns, an id match is not enough — check ownership.** `updatePollJob` had no author check at all, the poll twin of the one `updateNoteJob` carries and documents. The inbox's `bindObjectToSender` proves `attributedTo` matches the _signer_ and `object.id` is on the signer's origin, which a same-origin attacker still satisfies by attributing the Update to themselves while pointing `id` at another user's poll on the same server — so without ownership checks, any account on that server could rewrite a fellow user's stored poll's text, spoiler and tallies, `status_history` revision included, and the defacement read as a genuine edit by the victim. Both jobs compare `normalizeActorId(attributedTo)` against the stored status's `actorId`.
- **Every guard here is bracketed by tests on BOTH sides** — one that fails when it is loosened and one when it is tightened. That is not belt-and-braces, it is the only way to record that a guard has a correct _width_: `accepts an announce naming a same-origin permalink for the boosted status` is what fails if someone "hardens" the origin check into an id check.
- **This guard does not make an Announce's target safe, and the distinction is easy to misread.** A
  boost of an ALREADY-STORED status never reaches the guard at all — `getStatus({ statusId: object
})` resolves it and skips the whole branch — and `createAnnounce` itself checks only that the
  original _exists_.
  - The audience check is a separate step AFTER both arms: a public or unlisted Announce whose
    target is not `isStatusPubliclyReadable` is dropped. `createRelayAnnounceJob`'s `isPublicStatus`
    is stricter still — listed public only (Public in `to`), because the federated timeline is a
    discovery surface an unlisted note must stay off, and `getFederatedStatusDeliveryInboxes`
    forwards only listed-public statuses to relays for the same reason.
  - A **followers-only** Announce of a non-public target is still admitted on purpose (pinned by
    `preserves authorized private announce of a followers-only status`), and `mainTimelineRule` puts
    it only in the home timelines of the announcer's local followers who may read the original too
    (`canActorReadStatus` asks about both). `getMastodonStatus` asks again on every API read.
  - Local boosts are gated before they exist: `userAnnounce` (`lib/actions/announce.ts`) refuses
    anything but a readable public/unlisted status, or the booster's own followers-only post boosted
    back to the same followers (Mastodon's `StatusPolicy#reblog?`).
  - None of this is the origin guard's doing — do not read the guard's presence as audience
    coverage.
- **The boost, relay and forward paths bind the fetched note's AUTHOR to its id's origin, in
  `dispatchCreateNoteOrPollJob`.** All three hand an origin-fetched note to
  `createNoteJob`/`createPollJob` without a `verifiedSenderActorId` — authenticity comes from the
  fetch, not the sender's signature — so `actorMatchesVerifiedSender` fails open and the child job
  stores whatever `attributedTo` claims.
  - Each caller pins `note.id` to the origin it fetched (`isSameActivityPubOrigin(note.id,
<requested id>)`), but that only proves the origin vouches for the _document_: without the
    author binding, any federated actor could Announce a note on its own origin attributed to a
    LOCAL actor and have it stored, shown on that actor's profile and fanned out as theirs. The
    dispatcher therefore refuses a note whose `attributedTo` is not same-origin with its `id` — the
    same pair `fetchQuoteTargetForCreate`, `resolveInboundQuotedStatus` and `fetchRemoteStatusJob`
    apply — at the one seam all three callers share, so a new caller inherits it.
  - It checks `extractActivityPubId(attributedTo)`, the id `normalizeActivityPubContent` goes on to
    store, not the raw value: an embedded actor object or a multi-valued array (PeerTube names the
    account and the channel) survives compaction as-is, and gating the raw value refused every such
    note even when its author was on the note's own origin.
  - `processForwardedActivityJob` already implied the binding on its own (its pointer must share the
    claimed actor's origin, and the fetched `attributedTo` must equal that actor), so the check is
    load-bearing for the boost and relay paths; it is pinned by `refuses a fetched note attributed
to an actor on another origin` in `createAnnounceJob.test.ts` and
    `createRelayAnnounceJob.test.ts`.
- **`recordActorIfNeeded` refuses an actor whose fetched `person.id` is on another origin than the
  id it was asked for, and keys a new row on `person.id`, never on the requested id**
  (`getRequestedActorPerson` and `recordActorIfNeeded` in `lib/actions/utils.ts`; the origin check
  runs on both the create and the refresh path). `getActorPerson` only guarantees the document
  belongs to `person.id`'s origin, not that it is the actor asked for.
  - Requesting `https://evil.example/x` whose document claims `https://victim.example/users/alice`
    returns alice's real document, and the row used to be written as id `evil.example/x`, username
    `alice`, domain `victim.example`: the handle `@alice@victim.example` resolved to a row
    evil.example answered for on every refresh, inbox and key included. A same-origin canonical form
    (Mastodon serves `/@bob` with id `/users/bob`) is still accepted — an exact-id match would
    refuse it — but the row is stored under `/users/bob`, and an alias request answers with the row
    already stored under `person.id` when there is one, never rewriting it.
  - **The alias's document is never persisted** — not by `recordActorIfNeeded`, and not by
    `getProfileData`, whose WebFinger `self` link is not bound to the handle's domain and so can
    name any URL. Both apply one rule, `getPersistableActorPerson` in `lib/actions/utils.ts`: a
    document fetched from its own id is written as-is; otherwise a row already stored under
    `person.id` is left untouched (profile, key, inboxes and counters), and when there is none,
    `person.id` is re-fetched and only the document that URL serves is stored, and only when that
    document's `id` is exactly `person.id`; a failed re-fetch, or one naming yet another id, records
    nothing (Mastodon re-fetches the same way). `getProfileData` still renders the fetched document;
    only the write is gated.
  - Persisting the alias's document put whatever any same-origin URL served (a user upload claiming
    `/users/alice` with its own `publicKey` and `inbox`) onto the REAL actor's row, and inbound
    signature verification trusts a stored row's key for its keyId, so that document's key would
    have verified activities signed as alice.
  - The refresh path only ever re-fetches a row's own id, so it cannot write an alias-served key
    onto a canonical row either.
  - Keying the row on the alias let any URL the origin answers for (`/@alice`, `/users/alice/`,
    `/users/alice?x`, which a hostile collection can list) occupy the actor's UNIQUE `(username,
domain)`, after which the real id could never be recorded and every activity from it failed on
    the constraint.
  - Callers that write rows pointing at the target after recording it (the follow and block routes
    and `fetchRemoteStatusJob`'s note author) use the returned actor's `id`; the inbound handlers
    that store a signed activity's own actor (likes, reactions, votes, announces and inbox-delivered
    notes) need not, because the signature guard pins that actor to the verified key owner — the
    document's own id — up to `normalizeActorId`. A note fetched from its origin without a verified
    sender (boost, relay, forward, quote) still stores its `attributedTo` as written; only that
    origin chooses it, and an alias there leaves only that origin's own notes pointing at an id with
    no row; collection counters are keyed on the stored row's id, the key `hasActorCounters` reads.
  - **What the origin check does NOT prove:** sharing an origin shows that one host vouches for the
    id, username and domain — not that the handle is genuine. Any document that host serves (a user
    upload on a same-origin media path, for one) can claim any `preferredUsername` on it; the next
    bullet is what closes that.
  - A split-domain deployment is unaffected because its WebFinger `self` link names the actor id
    itself (Mastodon's and this instance's both do), so the requested and fetched ids agree; only a
    `self` link naming a cross-origin ALIAS is refused here, and `getProfileData` still renders that
    profile, persisting it under the rule above.
  - Rows stored before these guards are not repaired: a row whose id is an alias (or a cross-origin
    id) still holds its handle, is still refreshed by its own id, and recording the real id while it
    exists returns nothing (with a warning) instead of throwing — an operator removes it.
  - Pinned by `lib/actions/utils.actorBinding.test.ts` and
    `app/(timeline)/[actor]/getProfileData.actorBinding.test.ts`, which run the real
    `getActorPerson` against a real database and bracket the guard on both sides.
- **Every ActivityPub GET reads a body only when it is labelled ActivityPub, and a new remote actor row is created only when its host's WebFinger confirms the handle** — the two halves of Mastodon's CVE-2024-23832 fix. Both answer the hole the origin check leaves: a JSON file uploaded to a Pleroma/Akkoma instance that serves media from its own domain is same-origin with every actor there, so it could serve `{ id: <its own URL>, preferredUsername: 'admin', inbox, publicKey }`, be recorded as `@admin@thathost`, and have its key accepted by `getSenderPublicKey` for inbox signatures.
  - **Content type — `isActivityPubDocumentResponse` (`lib/activities/activityPubResponse.ts`).** A 200 is read as a document only when its `Content-Type` is `application/activity+json` (any parameters) or `application/ld+json` whose `profile` lists `https://www.w3.org/ns/activitystreams`; anything else — `application/json`, `application/octet-stream`, `text/plain`, bare `application/ld+json` — is treated like a failed fetch and logged. That is exactly Mastodon's `valid_activitypub_content_type?`, so every server Mastodon federates with already passes; observed: Mastodon, Misskey, Akkoma and PeerTube send `application/activity+json; charset=utf-8` and Lemmy the bare type (GoToSocial answers unsigned fetches with 401, so it was not observed — it federates with Mastodon, which applies the same rule). It is the one thing an upload cannot choose. It gates `getActorPerson`, `getNote`, `getActorCollections` (root and pages), `fetchRemoteStatusJob`, the forwarded-Delete Tombstone in `processForwardedActivityJob` (a 404/410 still confirms; a 200 counts only as a labelled Tombstone), the stamp fetch in `verifyRemoteQuote`, and the inbox key fetch in `getSenderPublicKey`. **A new ActivityPub GET must use it instead of a bare `statusCode === 200`.** WebFinger (a fixed `/.well-known` path an upload cannot occupy) and the non-ActivityPub Misskey/Pixelfed JSON APIs are not gated.
  - **Handle — `confirmActorHandle` (`lib/activities/confirmActorHandle.ts`).** Before
    `recordActorIfNeeded` or `getProfileData` CREATES a remote actor row, and before
    `getSenderPublicKey` accepts the key of a sender with no stored row, WebFinger must name
    `person.id` (normalized) as a `self` link, and the row is written under the handle that
    WebFinger confirmed — never under a username nobody vouched for. Only ActivityPub-typed
    `self` links count (`application/activity+json` or the ActivityStreams `ld+json` profile,
    `getActivityPubSelfHrefs` in `lib/activities/getWebfingerDocument.ts`, which
    `getWebfingerSelf` also uses); untyped `self` links count only when no `self` link has a
    type, as in Mastodon, so an HTML profile `self` link never confirms or resolves an actor.
    - **First question: `acct:<preferredUsername>@<host of person.id>` on that host**, and when it
      confirms, the row is `preferredUsername@<actor host>`. **Split-domain deployments confirm
      here** because the actor host answers WebFinger for `user@<actor host>` too (Mastodon's
      `WEB_DOMAIN`, GoToSocial's `host`, Pleroma/Akkoma, this server), naming the handle's domain as
      `subject`; the row keeps the actor host and that `subject` is not asked.
    - **The handle the viewer typed is never asked** — `@x@evil.example`'s own WebFinger can point
      `self` at anyone's upload, which is the profile-page form of the attack.
    - **Second question, only when the actor host does not confirm**, as Mastodon does: the handle
      the actor document names in its FEP-2c59 `webfinger` property or, when that one is malformed
      or cannot be asked (it names the actor host handle itself, as WordPress's always does, a
      blocked domain or this instance), the `subject` the actor host answered with (Mastodon's
      `subject` redirect). Only the first that can be asked is asked. That handle's domain must
      answer with the SAME handle as its `subject` (one hop, no chains) and `person.id` as a `self`
      link, it is checked against the federation policy (`canFederateWithDomain`) and skipped when
      it is this instance (`isLocalFederationDomain`) before it is asked, and the lookup never
      follows a redirect to another host. The row then stores that domain's handle, and
      `localizeAccount` shows a qualified `acct` with the stored domain rather than the id's host.
    - **Accepted trade-off, kept for Mastodon parity:** the `webfinger` property is chosen by the
      document, not its host, so an upload a host serves AS ActivityPub could name a domain its
      author controls, be confirmed there, and be recorded as `x@<that domain>` with an id on the
      host that served it. It can never take a username on that host, but it passes the same-origin
      rules keyed on the actor id (`bindObjectToSender` co-authors, note ids in
      `dispatchCreateNoteOrPollJob`, quote stamps, forwarding) as if it belonged there. The
      content-type gate above already refuses uploads served under any other type, which leaves only
      hosts that serve user uploads as ActivityPub.
    - A malformed `webfinger` or `subject` (more than one `@`, a path, userinfo, a non-`acct` URI)
      is ignored, not followed. A host whose WebFinger is down or does not know the handle gets no
      row; `getProfileData` still renders the profile.
    - **Any `self` link counts, not the first:** Lemmy answers `acct:lemmy@lemmy.ml` with both the
      person and the community of that name, as Mbin does for a user and a magazine sharing a name.
    - **Only creation is gated:** the row fixes `username@domain` until the actor itself renames,
      the refresh paths re-fetch the row's own id and rewrite the handle only through the
      WebFinger-confirmed `confirmRemoteHandleChange` check (an unconfirmed claim aborts the
      refresh; see the remote-rename bullet in
      [architecture.md](architecture.md#agents-actor-profile-deletion-federation)), and a WebFinger
      outage must not stop a known actor from refreshing.
    - **Signature verification is gated too, not only the row:** a row is not the only place a
      handle shows up. `createNoteJob` stores an inbox-delivered note alongside
      `recordActorIfNeeded` even when that records nothing, likes are stored first, and the web post
      renders a status with no actor row as `@<path segment>@<actor host>` linking to the real
      account — so an upload a host serves AS ActivityPub (a media proxy re-serving the upstream
      type) could still post under that host's name if only the row were gated. `getSenderPublicKey`
      therefore confirms the key owner's handle (`preferredUsername` from the owner document, which
      owner validation already fetches for a path-based key) before returning a fetched key,
      Mastodon's order, with the key fetch's own budget (`numberOfRetry: 0`, the 3 s timeout, for
      each of the at most two lookups) and, like it, `allowCrossHostRedirects: false` — it runs
      before the signature is verified, and a hop would reach a host no domain block was checked
      against.
    - **A known signer is never asked:** a `#main-key` keyId whose owner has a stored row is
      answered from the row before any fetch; a path-based keyId (GoToSocial's `/users/x/main-key`,
      which matches no row and so is fetched on every request) skips the lookup once its owner
      resolves to a stored row; and an ACCEPTED relay (`getAcceptedRelays`, matched on its `actorId`
      normalized by `normalizeActorId`; `getRelayByActorId` is not used because an unsubscribed row
      keeps the same `actorId`) skips it too. A relay actor never gets an actor row, so without that
      every relayed post paid a WebFinger lookup on the inbox path and a slow or rate-limited relay
      WebFinger turned its Announces into 401s.
    - A relay accepted since this check existed had its Accept verified through it while pending;
      one accepted before is not re-confirmed, the same caveat as old rows. Any other sender whose
      deliveries never record a row pays one lookup per inbox POST; signed GETs never reach this
      path.
    - Rows created before this check are not re-confirmed — the same "operator removes it" caveat as
      the alias rows above.
    - **User domain blocks match both the actor id's host and the stored handle domain** at the read
      sites (`getRelevantStatusDomains` reads `status.actor.domain` and the boosted author's,
      `getRelationship`'s `domain_blocking` checks the target row's `domain` too), because a client
      takes the domain to block from the `acct` it shows.
    - The follow-severing on a new block and instance-level domain policy still key on the id's host
      only, so blocking a redirected handle domain hides the account but does not sever its follows;
      blocking the id's host does both.
    - Pinned on both sides by the `refuses a handle its host does not vouch for` block in
      `lib/actions/utils.actorBinding.test.ts` (forged upload, missing WebFinger, wrong host, a
      FEP-2c59 `webfinger` handle stored under its domain, a `subject` redirect stored under its
      handle, Lemmy's two `self` links, refresh without WebFinger, accepted and refused content
      types), `renders but does not record an actor whose host does not confirm its handle`,
      `records an actor its webfinger domain confirms under that domain` and `records an actor under
the handle its host redirects to` in `getProfileData.actorBinding.test.ts`, the content-type
      cases and the `confirms an unknown sender through its host WebFinger` block (subject redirect,
      `webfinger` property, accepted and pending relays), `domainBlockFilter.test.ts` and
      `relationship.test.ts` (stored handle domain) and `does not ask WebFinger about a path-based
key whose owner is stored` in `getSenderPublicKey.test.ts`,
      `lib/activities/confirmActorHandle.test.ts` (host with port, host-case noise, host-less ids,
      the `webfinger` property, its precedence over the redirect's subject and the fallback when it
      cannot be asked, chain, domain-block, own-instance and malformed-subject cases),
      `lib/services/accounts/localizeAccount.test.ts`, and
      `lib/activities/activityPubResponse.test.ts`.

<a id="agents-actor-usernames-are-case-insensitive"></a>
<a id="review-actor-usernames"></a>

### Actor Usernames Are Case-Insensitive

A local actor's username is not a label on its identity, it **is** its identity: `getLocalActorId` builds `https://<domain>/users/<username>` and every ActivityPub id downstream is derived from that string (`getLocalStatusId` is literally `${actorId}/statuses/${n}`). So casing is a correctness question on two separate axes, and both are handled. (The in-place rename softens this in one direction only: the id and every id derived from it keep the username they were minted with forever — what a rename changes is the stored handle, the Person document's `preferredUsername`/`webfinger` and the profile URL, while the ledger keeps the old ones resolving. See the handle-rename bullets in [architecture.md](architecture.md#agents-actor-profile-deletion-federation).)

- **Every local username this instance MINTS is lowercased** — trim then lowercase, deliberately as
  minimal as `normalizeEmail`. It is layered the same way email normalization is:
  `localUsernameSchema` (both creation routes), `registerAccount` (so a direct service call cannot
  bypass the schema), and `createAccount`/`createActorForAccount`. The last two normalize into a
  local variable that feeds BOTH the `username` column and `getLocalActorId`, so the column and the
  id are derived from one value and cannot drift.
  - **There are TWO spellings of the rule, not one**: `normalizeUsername`
    (`lib/utils/normalizeUsername.ts`) and the schema's own Zod `.trim().toLowerCase()` chain —
    exactly the relationship the email schemas have with `normalizeEmail`. Nothing makes them agree
    by construction, so `localUsername.test.ts` asserts `localUsernameSchema.parse(x) ===
normalizeUsername(x)` over a table; teach one to strip a trailing dot and that test is what
    catches the other not following.
  - And `createAccount`/`createActorForAccount` are the two ACCOUNT-facing mint paths, **not** the
    only places a local actor row is written: `getFederationSigningActor`
    (`lib/database/domains/actor/federationSigner.ts`) inserts its own row with a non-empty
    `privateKey`, touching neither method. It is safe because it derives its `username` and its
    `getFederationSigningActorId` from one variable too — the same argument, made separately.
  - And because every new mint is lowercase, a mint race is a lowercase-vs-lowercase collision the
    case-sensitive `actors` unique index still catches.
- **Folding in `localUsernameSchema` runs BEFORE the reserved-name refine, and that ordering is load-bearing.** `isFederationSigningActorUsername` is a case-sensitive `startsWith('__instance__')`, so `__INSTANCE__` passed the check and minted a confusable neighbour of the instance actor at a _different_ id. Sitting before `.max()` is defensive only, NOT load-bearing: the one lengthening mapping is `İ` -> `i` + U+0307, and U+0307 is not in `LOCAL_USERNAME_PATTERN`, so the regex refuses such input wherever `.max()` sits. `LOCAL_USERNAME_PATTERN` still names `A-Z` on purpose: it describes what a caller may SEND, and by the time it runs there is none left.
- **Username lookups fold through `findActorRowByUsername`** (`lib/database/kysely/usernameMatch.ts`, for both `getActorFromUsername` and `isUsernameExists`) — covering `/@user`, the whole ActivityPub surface behind `OnlyLocalUserGuard`, WebFinger, mentions (which go through WebFinger), `/api/v1/accounts/lookup`, `authorize_interaction`, the actor archive, and the `resolve=true` branch of both search routes. **It is not yet universal, so do not read the rule as one:** `getExactAccountIds` (`lib/database/domains/search/accounts.ts`) resolves an exact handle with a lone `LOWER(username) = ?` **and** a `LOWER(domain) = ?` — no exact arm, no precedence ordering — and it runs on EVERY `searchAccountIds` call, not only the resolve branch. So search and lookup disagree on `alice@Example.COM`, and the SQLite ASCII-fold gap below is live in that one path. Pre-existing; unifying it is its own change. `isUsernameExists` folding is what stops a second `Alice` from being minted beside an existing `alice`.
- **It is exact-match-first, then folded — NOT a single `lower(username) = ?`, for two independent reasons.** (1) SQL `lower()` and JS `toLowerCase()` are not the same function: SQLite's builtin folds ASCII only, so a remote actor named `Фёдор` has its stored value fold to `Фёдор` while the JS side folds the identical input to `фёдор`, and a fold-only query stops finding a row that resolves today. Trying exact first means no lookup that works now can break, on any backend, for any charset. (2) Local actors minted before normalization keep their casing — their ids are already federated, so they are deliberately NOT migrated — which means an instance can hold both `Alice` and `alice`, and `/@Alice` must not start resolving to `alice`. "Exact wins" says that without a tiebreak clause. The folded arm orders by `createdAt` then `id` so an unmatched casing resolves to whoever claimed the name first, rather than to whatever the index yields. It folds with a bare `toLowerCase()`, **not** `normalizeUsername` — that also trims, and a trim here is not a fold at all: it compares a TRIMMED input against an UNTRIMMED `lower(username)`, so `' alice '` found `alice` while `alice` could never find a stored `'alice '`. An asymmetric match can only ever ADD rows, so `/users/%20alice%20` can serve alice's whole ActivityPub surface. (Shared-cache keys are NOT the reason — case folding creates URL variants regardless.)
- **The `20260826120000_add_actors_lower_username_index` migration added the functional index the
  folded arm reads** — `(lower(username), domain)`, identical on both backends
  (`lib/database/testing/schemaInvariants.test.ts` pins it). Without it the folded arm sequentially
  scans `actors` on exactly the requests least able to afford it: an unknown handle (404 traffic),
  the first lookup of a remote actor, account search — on a table that grows with every remote
  account this instance has ever seen.
  - Verified an index scan with both columns as index conditions on PostgreSQL 17 (50k rows) and
    SQLite.
  - It is **not unique**: an instance may already hold a case-colliding pair, and a unique index
    would refuse to build there; collision is refused at the application layer by
    `isUsernameExists`.
  - **MySQL is skipped rather than translated.** Its default collations (`utf8mb4_0900_ai_ci` and
    friends) are already case-insensitive, so the exact arm folds on its own — and so does
    `actors_username_domain_unique`, so a case-colliding pair cannot exist there at all, and the
    folded arm never runs. A second query would find nothing the first did not and would find it by
    scanning `actors`, since the statement is the least portable of the three (`((lower(username)),
domain)`, no `IF NOT EXISTS` on `CREATE INDEX`, backtick quoting, functional indexes only from
    8.0.13, and never in MariaDB, which the `mysql2` client also reaches).
  - An operator who puts a `_bin`/`_cs` collation on `actors` gets case-sensitive usernames on MySQL
    — the behaviour that backend always had, not a new regression.
  - `lib/database/testing/schemaInvariants.test.ts` reads the index definition (`sqlite_master` on
    SQLite, `pg_indexes` on PostgreSQL) because a revert is invisible in results — every functional
    test passes against a table with no index at all, and `PRAGMA index_info` reports a null column
    name for an expression.
- **A reserved username is reserved case-INSENSITIVELY, and `OnlyLocalUserGuard` enforces that at
  the URI.** Resolving by username is what made this necessary: `__INSTANCE__` was registerable
  before the refine folded casing, and the folded arm answers a request for `__instance__` with that
  account's actor — a user-owned Person document, inbox, outbox and followers served at
  `getFederationSigningActorId(domain)` itself, past the `actor.account` check and without
  `allowFederationSigningActor`, until `getFederationSigningActor()` first runs on that domain.
  - The guard therefore 404s a request whose segment folds to a username this instance could itself
    MINT a signer on — `isFederationSigningActorIdUsername`, `/^__instance__([1-9]\d*)?$/` — unless
    the resolved actor IS the genuine signing actor, gated on the REQUESTED segment rather than the
    resolved row.
  - **That is deliberately narrower than the `isFederationSigningActorUsername` prefix the mint
    refine reserves, and the two must not be unified.** The prefix form de-federates a legacy
    `__instance__archive` or `__instance__0` account — 404ing an actor document and inbox that work
    on `main` — while the precise form is not "every id that can ever be a signer" either:
    `getExistingHeadlessActor` ADOPTS any headless `__instance__%` Service row and validates it with
    the loose form, so an instance can legitimately sign as `__instance__archive`. Narrowing
    `isValidFederationSigningSQLActor`/`isFederationSigningActor` onto the precise form would
    silently end federation signing there.
  - The guard survives the split because an adopted signer's name falls outside the precise
    predicate, so the reserved-name test never fires for it.
  - Serving the genuine signer needs BOTH of the guard's checks — `isAllowedActor`'s
    `allowFederationSigningActor` disjunct (an accountless signer reaches the handler only through
    it, on the 9 of 14 invocations that opt in) and the `!isFederationSigningActor(actor)` conjunct
    (which covers a signer whose name the minter CAN emit). Neither is redundant with the other.
- **`OnlyLocalUserGuard` resolves by username, not by rebuilding the actor id from the path segment.** It fronts the entire ActivityPub surface — actor document, inbox, outbox, followers, following, statuses, collections — and the rebuilt id could only ever match one spelling, so it answered `/api/users/Alice` and 404'd `/api/users/alice` while every human-facing surface folded. The host binding is unchanged: matching `domain` against `headerHost` is the same constraint as requiring the id to have been minted on this host, because both are written from one value at mint time.
- **`domain` matching inside the lookup stays case-sensitive**, which is what it already was — folding it is a separate change with its own index implications. Do NOT justify that by saying callers normalize it first: `parseAccountHandle` does, but `app/api/v1/accounts/lookup/route.ts` has its own locally-shadowed `parseAccountHandle` that does not, and `resolveStatusFromPath.ts` carries its own lowercased-then-exact domain fallback (it asks with the folded domain first, so the exact-username row wins over a case-variant handle, then with the path's own spelling for legacy mixed-case rows). `getWebFingerResponse` carries the same fallback precisely because that is not a guarantee.
- **A remote username is validated like Mastodon's `Account` model** (`USERNAME_ONLY_RE` =
  `/\A[a-z0-9_]+([.-]+[a-z0-9_]+)*\z/i`, after `squish`): `isValidRemoteUsername` / `squishUsername`
  in `lib/utils/username.ts`, ASCII only.
  - The length limit is the smaller of Mastodon's 2048 (`USERNAME_LENGTH_HARD_LIMIT`) and the 255 of
    the `actors.username` column, so 255. `squishUsername` follows Rails' `[[:space:]]`: U+0085 is
    whitespace, U+FEFF is not. A stored username cannot start with `=`, `+`, `-` or `@`, so a
    hostile server cannot plant a spreadsheet formula in a CSV export.
  - The one chokepoint is `confirmActorHandle`, which every path that CREATES a remote row passes
    (`recordActorIfNeeded`, `getProfileData`, `getSenderPublicKey`). As in Mastodon, what is
    validated is the handle that would be STORED, not `preferredUsername` itself: an invalid claimed
    name (logged) only disqualifies the host handle, so the handle can still come from the FEP-2c59
    `webfinger` property, or, when the claimed name is still URL-safe, from the `subject` the host
    answers with (`check_webfinger!`).
  - Every candidate is validated by `parseAcct`; if none confirms, `confirmActorHandle` returns
    `null`, the actor is not recorded and a `Refused remote actor whose handle WebFinger does not
confirm` line is logged.
  - The refresh paths (`updateActor`, inbound `Update(Person)`) follow a rename only through the
    WebFinger-confirmed `confirmRemoteHandleChange` check (see
    [architecture.md](architecture.md#agents-actor-profile-deletion-federation)): a claimed handle
    that does not confirm aborts the whole refresh, so a profile is never recorded under an
    unconfirmed handle, and the stored username is otherwise never rewritten.
  - A new LOCAL username must satisfy the same rule (`localUsernameSchema`: no leading or trailing
    dot or dash), so peers that apply Mastodon's rule can federate with it; existing local rows are
    untouched.
  - Rows stored before this check are not migrated; the CSV exports (`lib/services/exports/`) omit a
    remote actor whose stored username is invalid and log it, as Mastodon could never hold such a row.
    Valid rows are exported byte for byte.
- **Remote usernames are stored verbatim.** A remote server mints its own ids and chooses its own casing; we fold when _matching_ them, never when persisting. WebFinger answers with the STORED casing too (`subject` and the profile-page alias are built from `actor.username`), so a client that echoes the subject back gets the canonical handle rather than the casing it asked with.

<a id="agents-status-posts-actions"></a>

### Status Posts & Actions

Local polls federate as `Create(Question)` and edits as `Update(Question)` through
the same recipient selection as Notes. Delivery and AP fetch share the Question
builder: `oneOf`/`anyOf` options contain `type: Note`, `name`, and a `replies`
Collection with `totalItems`; `endTime` names the deadline and `closed` contains
that same timestamp once it passes. `votersCount` uses hydrated distinct voters
for either poll mode, falling back to the option sum only for single-choice
polls without a distinct count. With `hide_totals`, option `replies` are omitted
until expiration; the overall `votersCount` stays visible. Reply collection
counts, non-fitness attachments, sensitivity and interaction policy are shared;
delivery also includes the community `audience` when applicable and forces
`updated` on Updates.

A local poll stores its text rendered to HTML (`convertMarkdownText`), on
create and on edit alike, because its Bluesky copy reads it as HTML; a note
stores the Markdown its author typed. `GET /api/v1/statuses/:id/source` (and
the web composer's edit) returns editable Markdown for the caller's own posts:
a note or poll stored as HTML (a poll, an imported or older post) is turned
back into Markdown by `getEditableText`
(`lib/utils/text/storedHtmlToMarkdown.ts`), never returned as markup, while
text stored as Markdown (a note, a poll an older edit kept as typed) is
returned unchanged. Anyone else's status is returned as stored, unconverted;
a Bluesky post is returned as plain text.

Creation and changes to `endAt` schedule an expiration Update one second after
the deadline, deduplicated by status id and deadline. The job reads the current
poll, so a job for an earlier deadline after an extension sends its current
open state; deleted polls are skipped. Queueing this delayed update is best
effort and logs an error without failing the saved create or edit. Automatic
expiration delivery requires a queue that supports delayed messages (the
default database queue does); the inline NoQueue drops them. Live vote-count updates are not federated separately.

An inbound `Update(Question)` (`updatePollJob`) and the on-read refresh of a
remote poll (`syncRemotePoll`) follow Mastodon's
`ActivityPub::ProcessStatusUpdateService` and `Parser::PollParser`, sharing
`getPollChoicesFromQuestion` and `getPollEndAtFromQuestion`:

- **Staleness.** The origin's `updated` of the last applied Update is stored on
  the poll's content JSON (`remoteUpdatedAt`, no migration; written without a
  revision or an `updatedAt` bump when nothing else changed), and first
  recorded when the poll is stored (`createPollJob`, `fetchRemoteStatusJob`
  via `getPollFieldsFromQuestion`), so a poll first seen already edited is not
  reverted by that earlier edit arriving late. An Update whose
  `updated` is older is ignored (`already_updated_more_recently?`), logged at
  info; one with the same `updated` is handled as implicit (below), since
  `handle_explicit_update!` runs only for a strictly newer `updated`.
- **Implicit Updates.** An Update with no `updated`, or the same `updated` as
  the last applied one, is a tally refresh, not an
  edit (`handle_implicit_update!`, which never touches the text or spoiler, and
  `update_poll!` with `allow_significant_changes: false`): it applies the
  tallies, and only when the option set is unchanged — never the text or
  summary, an option change, a vote reset or a `oneOf`/`anyOf` switch. Leaving
  the deadline alone too is this project's choice: Mastodon's implicit path
  does set `expires_at` unless the options changed significantly, but a
  deadline move records a revision here, which a tally refresh should never
  do. `syncRemotePoll` (a fetch, not an Update) never resets votes or changes the
  options. It compares against the row re-read after the fetch and skips a
  document older than the last applied edit entirely, as Mastodon's
  `already_updated_more_recently?` does (its tallies may predate an option
  change that reset them). Otherwise it refreshes the tallies, and the text,
  summary and deadline only when the fetched option set and mode match the
  stored ones (an option edit is left whole to its Update). It records the
  fetched `updated` as `remoteUpdatedAt` when it is newer under the same match,
  so a late, older Update cannot revert what the fetch applied, while an Update
  that changes the options stays explicit and still applies. Every write it
  makes, a tally-only one included, passes the `remoteUpdatedAt` it read as
  `expectedRemoteUpdatedAt`: `updatePoll` reads and locks the row in its own
  transaction and, when an explicit Update committed in between (which always
  moves that value), writes nothing, not even the tallies.
- **Deadline.** A parseable string `closed` wins over `endTime`; any other
  truthy `closed` (a bare boolean, which the `Question` schema accepts) means
  the poll closed at processing time — unless the stored `endAt` has already
  passed, which is kept, so a redelivery or a `syncRemotePoll` read of a closed
  poll does not re-close it at a new "now" and record a revision each time;
  otherwise `endTime`. An unparseable
  value is "no deadline given": the stored `endAt` is kept (never NaN, which
  would be stored as null and hydrate as expired, adding a revision on every
  redelivery), and a new poll (`createPollJob`) falls back as if it had none.
- **Hidden tallies.** An option without `replies` keeps the stored tally at the
  same POSITION (by index, not title, so duplicate titles keep their own
  counts; `updatePoll` writes each tally to the stored row at that position and
  only where the title still matches). This is this project's choice: Mastodon
  omits `replies` for a `hide_totals` poll until it closes, and some servers
  never send them, so Mastodon's own rule — an absent count is 0 — would wipe
  the counts on every such Update. Only a brand-new poll starts an untallied
  option at 0.
- **Option changes.** On an explicit Update whose option set changes (added,
  removed or renamed titles, compared in order, or a `oneOf`/`anyOf` switch:
  `PollParser#significantly_changes?`) the votes are reset: `updatePoll` with
  `resetVotes` clears the poll's stored local votes (`poll_answers`,
  `poll_voters`) so local voters can vote again, replaces the options and seeds
  each with the Update's own tally (0 when absent) and the new `pollType`. An
  Update whose option set is unchanged only refreshes the tallies and leaves
  the recorded votes alone, as does one that carries no options at all.

Local pinned statuses federate through the actor's `featured` collection and
outbound `Add`/`Remove` activities:

- `GET /api/users/:username/collections/featured` serves an `OrderedCollection`
  with `@context: NOTE_ACTIVITY_CONTEXT` containing up to `MAX_PINNED_STATUSES`
  (5) of the local actor's pinned statuses that satisfy
  `isStatusPubliclyReadable` (public or unlisted `Note`/`Question` objects built
  by `toActivityPubObject`, newest pin first, excluding followers-only and
  direct posts, `Announce`s, and deleted statuses), with `totalItems` matching
  the served items.
- `POST /api/v1/statuses/:id/pin` and `POST /api/v1/statuses/:id/unpin` queue
  `SendFeaturedStatusJob` (`publishStatusPin`) only when the pin state changed
  (`pinStatusWithResult.isNew` on pin, or `unpinStatus` deleting a row on
  unpin). The job fans out an `Add` or `Remove` activity
  (`id: <statusId>#pin/<eventId>` or `<statusId>#unpin/<eventId>`,
  `object: <statusId>`, `target: <actorId>/collections/featured`) via
  `DeliverActivityJob` to the post's own audience (followers, plus accepted
  relays only for a listed public post), and only while the post is publicly
  readable: a followers-only pin is not in the collection and federates nothing.
  `eventId` is a random per-transition UUID stored in the job so retries keep
  the same activity id. At send time, the job checks the current pin state and
  drops a delayed `Add` after an unpin or `Remove` after a re-pin.
  Queueing is best effort and logs errors without failing the pin/unpin
  response; inbound remote `Add`/`Remove` activities are not handled.

Every surface that renders a status post — the home timeline, profiles, lists,
favourites, bookmarks, hashtags, search, and the status **detail**
page — MUST render it through the shared `Posts`/`Post` components in
`lib/components/posts`. Do **not** build a bespoke post row or a page-specific
action row: a post offers the **same action set everywhere**, and that
consistency is enforced by keeping the wiring in one place rather than per page.

- **Interactions on unstored remote statuses fetch and store them first.**
  Favouriting, reblogging, bookmarking or reacting to a remote status not stored
  yet fetches the full note and stores it (attachments, tags, polls, emoji)
  through the same path as an inbound boost of an unstored status — and so do
  replying to one (`in_reply_to_id` on POST /api/v1/statuses and the web composer alike), muting its conversation, or voting
  in its poll (POST /api/v1/polls/:id/votes). Resolving a status URL through
  `GET /api/v2/search` with `resolve=true` stores the status inline through
  this same path, so a resolve on an unseen URL takes as long as fetching and
  storing it (`GET /api/v2/search` with `resolve=true` is rate-limited in
  process to 30 requests per minute per authenticated actor, answering
  `429 { "error": "Too many requests" }` with `Retry-After`; an unauthenticated
  `resolve=true` request is refused with `401` before anything is counted, and
  plain searches without `resolve=true` are not counted). The requested id is checked before fetching: non-URL ids and
  served domains are refused, domain policy applies, and an existing row the
  viewer can't read is never fetched. A fetched note is accepted only when it
  is on the same origin as the requested id, with an author on that origin
  whose domain also passes federation policy, and a public or unlisted
  audience; the re-read after storing is gated by visibility. If storing
  fails after a successful fetch of a public note, the result is an
  unstored ephemeral status built from that fetched note, with no second
  fetch; if it was refused or the fetch failed, there is no status result.
  Because storing takes the inbound path, the note can land in local followers'
  home timelines and notify mentioned local users, matching Mastodon. The post
  page and the thread walk (`fetchRemoteStatusJob`) deliberately do NOT take
  this path, so they never touch home timelines or send notifications, but
  they do store a new note's attachments, tags and emoji, and move hashtag
  counts for public notes. A fetched `Question` (the requested note, a parent
  or a walked reply) is stored as a Poll with its choices, through the same
  `getPollFieldsFromQuestion` shape `createPollJob` uses, so it can be voted
  on; a `Question` that fails the poll schema is stored as a Note so it stays
  viewable. The thread walk stores a reply only when it is publicly addressed
  (public or unlisted, as the requested note must be) and its `inReplyTo`
  names a note of the thread — the requested note or a reply the walk already
  accepted, by id or by a url on the note's own origin (a url pointing at another host never counts), ignoring a trailing slash — so flat conversation
  collections work; anything else is skipped and not walked further. The web profile list, on the server-rendered first
  page and later pages alike, overlays the viewer's own like, repost and
  bookmark state, plus the stored reactions, for stored statuses the viewer
  can read, when the stored author matches the live one. A live like count of
  0 is filled from the stored count when the viewer liked the status. The
  overlay is best-effort: if the lookup fails, the live statuses are shown
  unchanged.
- **The action set is owned by `Posts`, not by pages.** `Posts` renders the full
  action row (reply, boost, like, bookmark, react) plus the `⋯` menu (quote,
  edit-own, change visibility / who-can-quote, delete-own; mute / block / report
  for other actors; copy link; open original) and wires reply/quote/edit itself.
  `Post` also renders the emoji **reaction chips** as a sibling directly above
  that action row. The chips follow the same `showActions` + `currentActor`
  gate, but degrade rather than disappearing: a reader who cannot react (logged
  out, `showActions={false}`, or a remote custom emoji this instance cannot
  react with) still sees them as read-only labels, and only the toggling is
  withheld. Reactions are **not** favourites and never touch the like button's
  state. A page
  must **not** pass per-status action callbacks (`onReply`, `onQuote`, `onEdit`)
  and must **not** hide individual actions — that per-page drift is exactly what
  this consolidation removed (profiles used to lack Quote/Edit; six feeds had a
  dead Reply button). To turn actions on, a signed-in page passes `currentActor`
  and `showActions`; that is the whole switch. (The lone exception is the status
  **detail** surface, `StatusBox`, which renders a single `<Post>` directly
  instead of through `Posts`; it drives the same shared `useInlineComposer` /
  `InlineStatusComposer` internally — that is the shared layer doing the wiring,
  not a page opting into per-status callbacks.)
  **Exception — the timeline's combined post** (`CombinedPostListItem`, a run of
  self-replies shown as one row on the home and list timelines and a local
  profile's Posts and Replies tabs, which all render through `TimelineFeed`
  rather than `Posts`): repost, bookmark and react live on its one
  shared action bar and act on the first post, its like acts on the first post
  too, and reply goes to the latest post (`Actions`' `splitTargets`). Every
  later part has its own Like beside its `⋯` menu, and a tucked-in reply has its
  own Reply and Like. Every later part and every tucked-in reply keeps its own
  `⋯` menu (the same `PostMenu`, so quote, copy link, pin/unpin-own, open
  original, mute, block, report, translate and edit/delete-own all work on that
  post), and "Show as separate posts" gives each post its full action bar. A
  new combined-style surface must not drop a post's `⋯` menu.
- **The chip row and the action row both span the whole status.** Each is pulled
  `-ml-13` — 13 spacing steps, which is the `size-10` avatar column plus its
  `gap-3`, so the pull tracks the root font size the way those two do — and each
  starts at the post's own left edge rather than under the text. The row spans
  the whole status, but its actions are **packed together at that left edge**:
  reply, boost, like, bookmark and react sit in one `gap-1` cluster and only the
  `⋯` menu is pushed to the far right, by an `ml-auto` on its wrapper (`Actions`
  passes it; `PostMenu` merges the class into its root). That grouping is the
  design system's — `ui_kits/web/Post.jsx` in the Design System project puts the
  same `ml-auto` on its `PostMenu`. The **auto margin is what does the work**:
  flexbox gives positive free space to auto margins _before_ `justify-content`
  ever sees it, so the kit's leftover `justify-between` on the row is inert and
  this row simply drops it rather than carrying a class that describes the
  opposite layout. Re-adding `justify-between` therefore changes nothing while
  the `ml-auto` is there — and spreads all five actions across the full width
  the moment it is not, which reads as five unrelated controls. Keep the pair
  as it is.
  Each row owns a separate `fullBleed` prop and the two default **differently**:
  `Actions` pulls unless a caller opts out, while `ReactionRow` pulls only when
  asked (`Post` passes `fullBleed={showsActionRow && fullBleed}`, so chips with
  no action row beneath them line up with the text instead of hanging off it;
  `Post`'s own `fullBleed={false}` turns both off for a row the thread line
  joins). A surface with
  no avatar column to pull back over ends up with neither — the fitness activity
  post, where each row already sits at its own container's padding edge: the
  reaction chips in the post body (`p-4`) and the action row alone in the footer
  (`px-4`), both 16px from the post's edge, so neither pulls back.
  Still give the row the **full width** of its container rather than seating it
  beside something else — but note what that now buys and what it does not. The
  spacing between the actions is a flat `gap-1` and is width-independent, so it
  is identical everywhere for free; the full width is what puts `⋯` on the
  post's right edge and gives the edit-history panel's `right-0` the same edge
  to line up with.
  One overlay does not hang off its own trigger: the edit-history panel is
  anchored to the **row** (its trigger's wrapper is deliberately not
  `relative`, so `Actions`' `relative` root is the containing block) and sits
  `right-0`, flush with the post's right edge. Anchored to the trigger it would
  start wherever that trigger lands — which moves with the engagement counts
  beside it now that the actions are packed left — and a 25rem panel from there
  runs past the post, where every card that wraps a post clips it. (Below `md`
  the panel is viewport-fixed and the post's width stops mattering.)
- **The picker that ADDS a reaction lives in the action row, not beside the
  chips** (`ReactionButton`, showing `SmilePlus` + the running total). The chips
  are a read-out; a post with no reactions yet renders no chip row at all. Both
  halves share one `ReactionState` from `useReactionState`, held by whoever lays
  out the post — `Post`, or the activity page's `ActivityPostFrame`, which builds its own post and
  therefore calls the hook itself and passes the state into `Actions`. The same
  applies to the bookmark: `useBookmarkState` is held by `Actions` and
  `BookmarkButton` only renders it.
- **Every `⋯` menu has "Bookmark folder"** (built into `PostMenu`, so the
  standalone menus of a combined post's parts and tucked-in replies have it
  too): a submenu of "No folder" and each of the viewer's folders as radio items,
  the current one checked, then "New folder…", which opens a small dialog that
  creates a folder and files the post in it (if the filing fails, the dialog
  stays open with the error and a retry files into the folder it created). Picking a folder on a post that is
  not bookmarked bookmarks and files it in one step
  (`PUT /api/v1/statuses/:id/bookmark_folder`), and the row's Bookmark button
  follows. The folders are fetched once, the first time any menu opens, into a
  shared client store (`lib/components/bookmarks/bookmarkFolderStore.ts`) that
  the Bookmarks page seeds and every folder write updates. The store holds one
  actor's folders, named by every call (`PostMenu` takes the row's
  `currentActor.id` as `viewerId` and offers no submenu without it), so after a
  profile switch in another tab the next page's menus load the new actor's
  folders and never show the old one's. A write to a list that has not loaded
  keeps the load pending, and a load that a write overtook is read again, but
  only by the newest load (a token per load), so loads left in flight across
  an actor switch and back never keep restarting each other. The Bookmarks
  page seeds the store with its server list only when the store is not loaded
  for that actor yet: a loaded store (a router-cache back navigation hands the
  page its first list again) may hold newer writes, so it is kept and
  refreshed in the background, and a write that lands during the refresh wins
  over it. A filing reaches the
  feed as `onBookmarkChanged(status, true, folderId)`, and every feed stores it
  with `withBookmarkChange` (`lib/components/posts/statusArray.ts`), so the
  menu it re-renders still checks that folder. The menu also keeps the folder
  it filed when a feed passes the status back without one.
- **A post narrower than 400px moves bookmark and react into the `⋯` menu**
  ("Bookmark" / "React to post", above the menu's own items). The width comes
  from a `ResizeObserver` on the row itself (`useCompactActionBar`), not a
  viewport breakpoint — a post can sit in a narrow column on a wide window.
  That is measured on the row's own border box, **including** the `-ml-13`
  pull, so a surface that turns `fullBleed` off is 52px narrower at the same
  viewport and collapses a little earlier. That is the rule working, not
  drifting: the row genuinely has less room, and collapsing on real available
  width is the whole reason this is not a breakpoint. Expect a band of window
  widths (roughly 466–499px) where a fitness activity's row is compact while
  the same status in the timeline is not. In
  that mode `ReactionButton` stays mounted with `hideTrigger` (it still owns the
  portalled picker), and the picker anchors to the `⋯` trigger, which is why
  `PostMenu` takes a `triggerRef`. A menu item that opens a focus-taking
  surface sets `deferUntilClosed` so it runs from `onCloseAutoFocus`, which also
  suppresses Radix's own focus restore — otherwise that restore lands after the
  panel has taken focus and pulls it straight back to the `⋯` trigger. A menu
  item also carries `disabled` while its own write is in flight: it has none of
  the busy styling the button it replaced had, so a tap during a pending write
  would otherwise be swallowed by the single-flight guard with nothing on screen
  to explain it. Whatever moves into the menu still has to surface its errors
  from the row — `ActionButtonError` is `position: absolute`, so it can anchor
  to the (`relative`) row without putting a flex item back into it.
- **Reply, quote, and edit open one shared inline composer** rendered beneath the
  post — `InlineStatusComposer`, driven by the `useInlineComposer` hook. Reply
  uses the compact `StatusReplyBox`; quote and edit use `PostBox` in the matching
  mode. Never re-implement a composer per page and never route quote/edit through
  a separate top-of-page box. Pass `isMediaUploadEnabled` (from
  `Boolean(mediaStorage)` in the server page's `getConfig()`) so the composer can
  attach media on every surface, not just the home timeline.
- **Pages supply only optional data-sync callbacks** for their own feed state:
  `onStatusCreated` (a reply/quote was created — prepend it if it belongs in this
  feed, otherwise ignore), `onPostUpdated` (an edit — replace the status in
  place), `onPostDeleted`, `onLikeChanged`, `onBookmarkChanged`,
  `onReactionsChanged` (the emoji-reaction rollups for a status changed). These
  mutate the page's own `statuses` copy; they never decide which actions are
  shown.
- **Read-only or logged-out surfaces** pass `showActions={false}` (optionally
  with `showReadOnlyStats` to show non-interactive engagement counts instead — as
  the logged-out landing feed and logged-out profile do). That is the _only_
  sanctioned way to reduce the action set — never omit callbacks to selectively
  hide an action.
- The bespoke fitness activity detail (`FitnessStatusDetail`) and the
  notification snippet (`StatusNotification`) are intentionally separate
  presentations and are outside this contract; everything else goes through
  `Posts`/`Post`. **That licenses a different page layout, not a different
  action row.** The fitness detail lays out its own post and therefore places
  the two halves of the reaction control by hand — `ReactionRow` in the post
  body under the figure band, and the picker trigger in the row below — but the row
  itself is the shared `<Actions>` (`fullBleed={false}`, its own
  `useReactionState` passed in), not a local copy. A hand-rolled row is exactly
  how that page drifted into a right-packed cluster with its own gaps while
  every other surface used the shared spacing.
  It now drives the shared `useInlineComposer` / `InlineStatusComposer` too, so
  **Edit and Quote are in its `⋯` like everywhere else** — the composer renders
  in the post, under the action row that opened it. `editable`
  without `onEdit` would only render a menu item that does nothing, so the two
  are wired together or not at all. Reply opens the same inline composer, at
  the top of the replies in the post, and shows the replies again if
  the reader had hidden them.
  What is still unwired is `onPostDeleted`/`onLikeChanged`/`onBookmarkChanged`,
  so a delete from the menu leaves the page showing a status that no longer
  exists. That is a **known gap it shares with `StatusBox`**, the non-fitness
  detail page, which wires none of them either — fix it in both or in neither,
  or the two detail surfaces disagree about what deleting a post does.
- **A surface may ADD an item to the `⋯`, never remove or replace one.**
  `Actions` takes `extraMenuItems: PostMenuExtraItem[]`, forwarded to
  `PostMenu`, for an action only that surface knows about the post — the fitness
  detail's "Change gear" is the only one today. An item is either a single
  action or a submenu of pick-one choices (`items`, rendered on the same
  `DropdownMenuSub` as "Change visibility"), and the two shapes are a union so a
  submenu carrying a dead `onSelect` is a type error. They render **after** the
  items a compact row has displaced into the menu (bookmark, react — those were
  in the row a moment ago, so they stay nearest it) and **before** the menu's
  own. There is deliberately no prop for hiding one of the menu's own items;
  that is the per-page drift this whole section exists to prevent.
- **Every author link in a post derives its href from `getActorProfileHref`
  (`lib/components/posts/actor.tsx`), and each one degrades to unlinked
  content where that answers `undefined`.** The three are the avatar
  (`ActorAvatar`), the display name (`ActorInfo`) and the boosted-by line
  (`BoostStatus` in `post.tsx`) — `ActorInfo` and `BoostStatus` fall back to
  plain text, `ActorAvatar` falls back to an unlinked wrapper around the same
  avatar (image or initials) it would otherwise link. A federated
  `preferredUsername` is a bare `z.string()` that `recordActorIfNeeded` writes
  verbatim, so it can normalise to nothing — and the mention built from one
  that does, `@@domain`, is a handle `parseAccountHandle` rejects. `ActorInfo`
  therefore does **not** simply render `getActorDisplayName(actor)` and
  `getActorMention(actor)`: when the username normalises to empty, the
  mention — and so both the href and the muted handle beside the name — falls
  back to the actor id's `handle`/`domain`/`href` tuple, the same one the
  no-actor case has always used, so the link's destination stays in step with
  the avatar beside it. The name is a separate fallback chain,
  `getActorDisplayName(actor) || idParts?.handle || ''`, that checks the
  actor's own `name` first: a named actor with a degenerate username keeps its
  name as the link text even though the mention under it switched to the
  actor id, and only an actor with neither a name nor a usable username is
  named from the actor-id handle too. Before this was shared, the avatar
  linked to `/@booster@domain` while the display name right next to it linked
  to `/@@domain` — a 404 — with **empty** link text, because
  `name || getDisplayUsername(username)` is `''` for the same actor. Covered
  by the matrix in `lib/components/posts/actor.test.tsx`; every case there
  passes against the old code except the degenerate-username ones. A Bluesky
  author is the one exception to the full mention: `ActorInfo` puts the butterfly
  mark (`BlueskyMark`, `lib/components/bluesky-mark.tsx`) before the muted
  handle and shows only `@handle`, without the `@bsky.app` suffix the mention
  carries, while the link's href keeps `/@handle@bsky.app`. A post on Bluesky
  whose author is not a Bluesky actor (an optimistic reply posted to Bluesky
  carries the viewer's local actor) gets the mark through `ActorInfo`'s
  `bluesky` prop, with its own handle unchanged.

#### Post media layout (`attachments.tsx`)

Post media layout rules (strip, grid, crops, captions, composer tiles) live in [docs/architecture.md → Post media layout](architecture.md#review-post-media-layout).

- **A lone picture is scaled by width — `min(100%, round(SINGLE_MAX_HEIGHT * ratio)px)`, capped at the file's own pixels so a thumbnail is never upscaled — never by capping the height of an `aspect-ratio` box**, which leaves the ratio to be re-derived from a clamped axis and is resolved inconsistently across browsers. Not `w-full`, not `aspect-video`.
- **`flex-none` on each strip item is what makes the strip overflow at all.** Without it the default `flex-shrink` squeezes every item to fit, so `scrollWidth === clientWidth` forever: no arrows, no peek, no scrolling, and every photo cropped. The whole feature turns off silently, which is why a test pins the class — jsdom lays nothing out, so nothing else at that level can carry the rule.
- **`STRIP_ITEM_MAX_WIDTH` (78%) and `scroll-snap-type: x proximity` are load-bearing, not tidy numbers.** No item can fill the strip, so the next one always peeks past the edge — the peek is what says "this scrolls" on a touch screen — and `mandatory` snapping pulls the peeking item onto the settled line as soon as the scroll settles and destroys that affordance.
- Captions expose independent Show more / Show less controls when their measured content exceeds the three-line clamp.
- **Every picture button carries an explicit `aria-label`.** `Media` names an image from its `alt`, but `attachment.name` is a required string that federation writes as `attachment.name || ''`, so an undescribed photo left the button announcing as a bare "button". Use the same wording as `ActorMediaGallery`: the description when there is one, `Open media <n>` otherwise.
- `MessageBubble`'s media cells carry `focus-visible:ring-inset` over the same full-bleed image shape, so their focus indicator is invisible too — a pre-existing bug, not a precedent to copy.

<a id="agents-local-usernames-are-actor-id-path-segments"></a>

### Local Usernames Are Actor-Id Path Segments

- **A local username is validated by ONE schema, `localUsernameSchema`
  (`lib/services/accounts/localUsername.ts`), because the charset is a correctness rule rather than
  a style preference.** `getLocalActorId` builds `https://${domain}/users/${username}` and does
  **not** percent-encode it, so at MINT time the username IS a path segment of the actor's canonical
  id — and a path segment is percent-**decoded** on the way back in. Since the in-place rename
  (`/api/v1/accounts/handle`) the coupling is one-way and frozen: the id keeps the username it was
  minted with forever, while the stored username can change, so after a rename the id's path segment
  is the handle the actor gave up, not its current one (see the handle-rename bullets in
  [architecture.md](architecture.md#agents-actor-profile-deletion-federation)).
  - Both creation paths used to let `%` through: `POST /api/v1/accounts` had an **unanchored**
    `/\w+/` (which only requires one word character _anywhere_, so `%6eull`, `nul%6c` and `a%2Fb`
    all passed) and `POST /api/v1/actors` had no charset check at all, only a length. So an account
    could be registered whose stored, federated id was `https://<domain>/users/%6eull`, and
    dereferencing that id decoded the segment to `null` and served whichever actor owns THAT name —
    their Person document, their public key, their outbox and followers — under a URI belonging to
    someone else.
  - Proved against Next's own route matcher: `/api/users/%6eull` and `/api/users/nul%6c` both match
    as `{ username: 'null' }`.
  - This is not hypothetical here, where the owner's account is genuinely named `null`.
  - It is identity/URI confusion, **not** signature forgery — the holder of the alias has no private
    key for the actor whose document is served — but `Block` and the `Undo` handlers pass the
    guard-resolved `actor.id`, so those do land on the impersonated actor.
- **Anchoring is the whole point, so pin it with a test rather than trusting the regex to read correctly.** Both the unanchored-`/\w+/` revert and dropping `^`/`$` from `LOCAL_USERNAME_PATTERN` leave a schema that still rejects `''` and `..`, so it looks like it is working; `localUsername.test.ts` and the two route-level suites fail on the percent-encoded cases specifically.
- **Do NOT unify it with the `USERNAME_PATTERN` in `getFallbackBlockedAccount`/`getFallbackMutedAccount`.** Those decide whether a **remote** actor id's last segment is safe to _display_ as a username. A remote server may legitimately mint names this instance refuses, so the two rules only look alike; sharing one constant would let a change to the local minting rule silently move what remote names render.
- **Sharing the schema also newly bounds a registered username at `LOCAL_USERNAME_MAX_LENGTH` (50), which registration did not previously enforce at all** — `POST /api/v1/actors` carried that limit, `POST /api/v1/accounts` carried none. That is a deliberate tightening rather than a preserved rule: `actors.username` is `varchar(255)`, so a longer name was storable and a 256-character one overflowed the column and 500'd on PostgreSQL instead of being refused.
- **A name ending in `.rss` (any case) is refused, because `/@<name>.rss` and `/users/<name>.rss` are RSS feed addresses** (`lib/utils/rssFeedPaths.ts`): `river.rss` would lose its profile page to the feed of `river`. A legacy row named that way still federates, since the proxy hands a profile feed address asked for with an ActivityPub or JSON `Accept` to the actor negotiation (see the RSS bullets under [Who May See an Actor's Statuses](#agents-who-may-see-an-actor-s-statuses)).
- **Validation is on creation only, so it cannot clean up rows that already exist.** An instance already holding a `%` in a username, or a name longer than the cap, keeps it — the schema is only consulted when a name is minted. If an instance has been running with the old schemas, check the stored usernames for a `%` before assuming the alias cannot already be present.

<a id="agents-local-actors-does-this-server-host-this-actor"></a>

### Local Actors ("does this server host this actor?")

- **The SQL test is `privateKey IS NOT NULL AND privateKey <> ''`, and it belongs to `isLocalActor` (`lib/database/kysely/visibility/localActor.ts`) — never write either half by hand.** Actor rows written by earlier remote-recording paths store the key they do not have as an **empty string**, not NULL. A null-only check therefore counts them as local: on production that was **216 of the 221** rows it matched, all on remote domains, which made the logged-out local timeline majority-remote. (It also put every domain those actors live on into `getLocalFollowersForActorId`'s "local domains" set — real, but unreachable: that method currently has no production callers.) The `20260821120000_normalize_empty_actor_private_key` migration rewrote the stored `''` to NULL; the `<> ''` half stays anyway, for databases restored from an older dump. It takes the `actors` expression builder, so a query on `actors` passes it straight to `where`: `.where(isLocalActor)`.
- **The JS test is truthiness — `Boolean(actor.privateKey)` — never `actor.privateKey !== ''`.** `getActorFromRow` omits `privateKey` from the domain object unless it is truthy, so the field is a real key or `undefined` and is **never** the empty string. `!== ''` is therefore always true: it reads like a local-actor filter and filters nothing. That is what let `addStatusToTimelines` fan every status out to remote recipients, giving them home-timeline rows and reply/mention notifications on accounts this server does not host.
- **An account-backed row is not necessarily local: never test `accountId` or `actor.account` alone for "this server hosts this profile".** A hosted Bluesky identity's actor row (`https://bsky.app/profile/<did>`, `network = 'bluesky'`, no keys) carries its owner's `accountId`, and it is a Bluesky actor, not an ActivityPub profile of this server. In SQL the test stays `isLocalActor` (`getActorsForAccount` filters on it, so the switcher, session and OAuth actor selection, `/api/v1/actors` and every other "the account's actors" read leave the Bluesky row out). In JS, for an actor that came from an id, a handle or a status author, use `isLocalAccountActor` (`lib/utils/blueskyId.ts`: `actor.account` set and not a Bluesky id; it does not need `privateKey` to have been selected). The session actor is always a local profile, so its own `actor.account` checks stay as they are. Signed-out visitors may see a hosted, active account's Bluesky posts and profile on the web and Mastodon read routes (`isHostedBlueskyActorPublic`; see Signed-in viewers only, apart from accounts hosted here, under Linked Bluesky accounts), and nothing more: everywhere else an owned Bluesky actor must behave exactly like an unowned one: no WebFinger or `/api/users/:username` surface, no e-mail to its account, absent from the directory, the user counts, the account export and Admin › Accounts, where only the remote list shows it, without an account (`getAdminAccounts` joins `accounts` only to a local profile, so no account filter matches it). `lib/database/domains/account/ownedBlueskyActorIsNotLocal.test.ts` and the `storeOwnedBlueskyActor` fixture (`lib/stub/blueskyPost.ts`) pin it.
- **The local public timeline must NOT join `actors`; it passes the local actor ids in as literal
  values** (`localPublicStatusesQuery`, `lib/database/domains/timeline/localPublic.ts`). Joining on
  `actors.id` — a unique key — leaves the planner no statistic correlating an actor with how much it
  posts, so it assumes an even spread.
  - On production that under-estimated the eligible rows ~48x (150 against 7,262) and the plan
    changed with `limit` alone, crossing over at 24: a page of 23 ran the ordered index scan in
    ~1ms, while the API's own default of 30 flipped to a parallel sequential scan of `actors` plus a
    sort — ~88ms and 35,108 buffers.
  - A local seed reproduces production's row counts but not its statistics, so it does not show that
    crossover; what it shows is worse. Buffers at limit 23/24/30 on a local PostgreSQL 17 seeded to
    production's shape: **literal ids 137/142/176; either join form carrying `<> ''` ~16,700 flat at
    every size; the same join with `IS NOT NULL` alone ~160/~164/~200.**
  - PostgreSQL compiles the inner join and the `whereExists` fallback to one plan, so the fallback
    is not the cheaper shape; only the literal-id form early-terminates (`Heap Fetches: 0`), which
    is why it is the only figure quoted exactly.
  - So it is the CORRECTNESS predicate that costs the plan — with it present, either join form loses
    early termination at _every_ page size, and widening the partial `actors_local_idx` predicate to
    match does not recover it.
  - The id read is itself capped at one past what the query can bind (`getLocalActorIdLimit`) — it
    runs on an anonymous path, and above the cap the list is discarded in favour of the semi-join,
    so fetching it whole would be pure waste.
  - **Adding `<> ''` to the join form without switching to literal ids makes this query dramatically
    worse** — the two halves of that change are not separable. `localPublicQueryShape.test.ts` pins
    the shape, because every result-based assertion passes against the slow one.
- **"Is this domain ours?" is answered by `isLocalDomain` / `getLocalDomainMatcher`
  (`lib/services/domains/localDomains.ts`, built on `createServedDomainMatcher` in
  `lib/utils/host.ts`), resolved per request — never `=== getConfig().host`.** The served domains
  are `ACTIVITIES_HOST`, the CONCRETE `ACTIVITIES_TRUSTED_HOSTS` entries and the domains turned on
  in Admin › Served domains (through `getServedHostConfig()`).
  - Multi-domain actor resolution is strictly per-domain: `null@llun.dev` and `null@llun.social` are
    distinct actors with separate followers and timelines, so a handle or username that does not
    exist on the queried served domain must return 404 and never alias across served domains (the
    former cross-domain `aliasServedLocalActor` fallback was reverted in #1019 for this reason).
  - Account search, lookup and v2 search use it to decide whether to WebFinger, `handleQuoteRequest`
    to refuse an inbound quote of our own note, forwarding to drop our own inboxes, inbound
    reactions to keep our actors' bare emoji shortcodes, and `processForwardedActivityJob` /
    `createRelayAnnounceJob` to skip re-fetching our own objects; before, each of those compared
    against the primary host alone, so a server on a second domain forwarded to itself and
    namespaced its own actors' emoji.
  - **A wildcard trusted host is not a served domain**: it exists to believe `X-Forwarded-Host`
    (`*.vercel.app` previews), not to claim every subdomain as this server.
  - **`federation.allowActorDomains` is not a served domain either**: it keeps its two older roles —
    the domains actors may be created on (`lib/services/domains/actorDomains.ts`; only its concrete
    entries count, a wildcard entry approves no actor domain, and a list of only wildcards approves
    nothing; when it is empty, the primary host, concrete trusted hosts and the Admin › Served
    domains rows that are on with "Existing users can add profiles here" on, so a wildcard trusted
    host never approves actor creation) and the federation-policy exemption — because in `allowlist`
    mode the admin form presents it as "Allowed servers", so it can hold remote servers.
  - `resolveAccountTarget`, `fetchQuoteTargetForCreate`, `persistInboundQuoteEdge`,
    `fetchEphemeralRemoteStatus`, `resolveActorRedirect` and `confirmActorHandle` still call
    `isLocalFederationDomain` (served domains plus `allowActorDomains`), unchanged.
  - The federation policy's `isLocalFederationDomain` / `canFederateWithDomain` / `isDomainAllowed`
    / `filterFederatedUrls` exempt the served domains plus `federation.allowActorDomains` (its
    wildcards included).
  - Comparing the port matters: the policy's `getDomainFromUrl` drops it, so locality is decided on
    the full URL, not on the domain the block lookups use.
  - **An undecidable policy is an error, never a "no".** When the server settings cannot be read
    and nothing current is cached, `canFederateWithDomain` / `filterFederatedUrls` still answer for
    local, blocked and allow-listed hosts and throw `FederationPolicyUnavailableError`
    (`lib/services/federation/policyUnavailable.ts`) for any other, because outbound jobs treat a
    "no" as a finished skip (a Delete or Block never sent). The policy stays decidable when the env
    pins an `open` mode, or an `allowlist` mode together with its allowed servers. An unpinned
    `federation.allowActorDomains` exempts no host while degraded (a stale entry would skip the block
    lookup), and `isLocalFederationDomain` throws for a host local only through the served stale list (with
    nothing cached the list is empty, so such a host reads as not local, as before).
  - A catch that would turn every error into a skip, a null or a 4xx (the shared inbox's 400,
    `getSenderPublicKeyDetails` and its key-rotation refresh, `recordRemoteActorBestEffort`, the
    actor-deletion fan-out, Flag reporter recording, bulk import and its overwrite pass, the
    status-action fetch, status creation on `/api/v1/statuses` and the legacy outbox, including storing a fetched quote
    target) calls
    `rethrowIfFederationPolicyUnavailable` first, so the error reaches a queue retry or a 5xx.
    `confirmActorHandle` skips an undecidable candidate domain like a refused one and throws only
    when no other candidate confirms.
  - **Never let it escape after a write a retry cannot redo.** The Note, Poll and Announce jobs
    record the actor before inserting the row, not alongside it. Inbox forwarding in
    `createNoteJob`, `updateNoteJob` and `deleteObjectJob` forwards to no one
    (`forwardToNoOneWhenFederationPolicyUnavailable`: a stored note returns early, a replayed edit
    appends history, a delete must not wait on forwarding). The inbound quote fetch and
    like/reaction actor recording keep swallowing it (each runs after its row is written), and so
    does `getActorPerson`, which runs inside actor recording. Unfollow (`undoFollow`) undoes the follow here and queues the Undo, whose job
    rechecks policy. `NoQueue`, which retries nothing, logs the error from an inline job instead
    of failing the request that published it after its own work committed; the inboxes use
    `publishSurfacingErrors`, which runs an inline job directly so the error still answers 5xx and the
    sender retries, the bulk-import route runs its inline job with `handle` so a failed run
    still finishes the import, and the move jobs (the outgoing start and
    the follower rewiring of an outgoing or inbound Move) publish through `publishSurfacingErrors`
    so a move is not marked started or queued while a follower job could not read the federation policy. Under `NoQueue` an immediate actor deletion's fan-out does not
    rethrow: it has no schedule a sweep would retry (a delayed one does, so it rethrows), so the data is deleted without the
    `Delete(Actor)` fan-out, as on a send failure.
  - A remote profile render shows the profile as unavailable (an undecidable handle domain leaves
    the actor rendered but unstored, as a refusal does), the
    not-found status page still shows its loading state, Bluesky sharing reports the bridge as
    unavailable, and read-only backfills (thread walks, collection and profile refreshes) still
    skip. Other user-facing reads answer 500 for that moment.
  - Widening "local" only skips work — no fetch, no WebFinger, no domain-block or allow-list lookup,
    no forward — and never stands in for a signature or ownership check; every rule is operator
    configuration, and an authority spelled with a `*` (literally, or `%2a` that the parser decodes)
    matches nothing, so a remote server cannot become local by spelling a rule.
  - The matcher is built once per call site (`createServedDomainMatcher` /
    `createHostRulesMatcher`), never per URL inside a fan-out loop.
  - Separately, `isOwnInstanceHost` answers for the host and every trusted host, wildcards included
    — the set better-auth trusts and `selectHeaderHost` accepts — which is what the media-URL
    helpers and the account-domain email links (`getServedLinkDomain`) need.

<a id="agents-who-may-see-an-actor-s-statuses"></a>

### Who May See an Actor's Statuses

- **`getActorStatuses` and `getAttachmentsForActor` FAIL OPEN: with none of `publicOnly`, `visibleToActorId` or `includeFollowersOnly` set, no visibility predicate is applied at all.** That is a real mode, not an oversight — it is how the owner sees their own private posts, and how `scripts/backup/actorArchive.ts` exports a complete history — but it means a caller that simply forgets the arguments gets the unfiltered query and no error. The profile page forgot them: `getProfileData` passed only `currentActorId`, which is **hydration-only** (it decides like/bookmark/reaction state, never which rows come back), so `/@user@domain` server-rendered the actor's followers-only posts and their direct messages **to logged-out visitors**, and the `getAttachmentsForActor` call beside it put those posts' images in the Media tab. `GET /api/v1/accounts/:id/media` — the "Load more" behind that tab — served the same set to anyone, with no session at all.
- **Resolve the audience with `resolveActorStatusesAudience` (`lib/services/statusAccess.ts`); do not spell the four arguments out per call site.** It answers `{ isOwner, isFollower, publicOnly, visibleToActorId, includeFollowersOnly, followersAudience }` from `(targetActor, currentActor)`, and it takes `Actor | null | undefined` deliberately. The `publicOnly: currentActor === null` spelling the statuses route used is safe **there** — `OptionalOAuthGuard` hands its handler `Actor | null`, never `undefined` — but it is not safe as a general rule: `getProfileData`'s viewer arrived through an OPTIONAL field a caller could simply omit, which the followers and following pages did, and for `undefined` that comparison is false, so the viewer reads as signed-in and all three arguments come out falsy. Normalising inside the resolver is what makes an omitted viewer fail closed instead of unfiltered.
- **The followers and following pages load `getProfileIdentity`, not `getProfileData`** (both in
  `app/(timeline)/[actor]/getProfileData.ts`).
  - They render only the actor's name, handle and follower/following counts, and for a local account
    `getProfileData` also loads the first page of statuses with full hydration, attachments, the
    fitness and gallery tab flags, gallery settings and a per-status `canActorReadStatus` pass — all
    thrown away.
  - `getProfileIdentity` shares `getProfileData`'s local-account gate (`findLocalProfileActor`: the
    handle split, the case-folding `getActorFromUsername`, and the `actor.account` check) and
    answers a local account from that one actor row — its `followersCount`/`followingCount` come
    from the same `total-followers:`/`total-following:` counter rows
    `getActorFollowersCount`/`getActorFollowingCount` read, defaulting to 0 the same way — in a
    handful of statements touching only `actors`, `accounts` and `counters`.
  - It returns no statuses, attachments or tab flags, so there is no audience to scope. Anything
    that is not a local account goes through `getProfileData`'s remote branch
    (`getRemoteProfileData`) unchanged: a signed-out visitor gets null (a 404), and a signed-in
    viewer gets the fetched profile with the same federation gates, persistence and counter sync.
    Its viewer is required just like `getProfileData`'s.
  - `getProfileData.identity.test.ts` pins the table set and bounds the statement count (at most 8)
    on a real database, and checks that both functions agree on the person and counts for exact-case
    and different-case handles. A new page that shows only who an actor is should use
    `getProfileIdentity` too.
- **The viewer's own follow row is read through `getViewerFollow`
  (`lib/services/getViewerFollow.ts`) on read paths, and through
  `database.getAcceptedOrRequestedFollow` everywhere else.** Rendering `/@user@domain` for a
  signed-in non-owner asks for that one row twice from two places that cannot see each other —
  `resolveActorStatusesAudience`, to decide whether followers-only posts are in scope, and
  `getRelationship`, for the follow button's state plus its reblog/notify preferences and language
  filter — so the helper wraps the lookup in React `cache` and the two collapse into one query per
  request.
  - It takes `(database, viewerId, targetActorId)` **positionally**: `cache` keys on argument
    identity, so the options-object spelling the database method itself uses would allocate a fresh
    key on every call and memoize nothing.
  - **Read paths only.** Follow, unfollow, block and follow-request authorize/reject each read the
    row, mutate it, then report the result through `getRelationship`; they reach the helper only
    _after_ their own write, which is a cold read, and routing one of their pre-mutation reads
    through it would make the response describe the state they just replaced.
  - `canActorReadSingleStatus` stays on the direct call, and that is a scope boundary rather than a
    claim that it never repeats — it does. It asks about whoever wrote a boosted ORIGINAL, once per
    status in `getProfileData`'s own per-status pass with no `followerStateByActorId` prefetch, so a
    profile carrying two boosts of the same followers-only author issues that query twice. Routing
    it through the helper too would collapse that as well and is safe, but it reaches a dozen
    further call sites (inbox handling, status create/edit, search, polls), most with no request
    scope at all, so it is left for its own change.
- **A REMOTE actor's live outbox is filtered to public and unlisted notes by `getActorPosts` itself.** The remote profile page and `GET /api/v1/accounts/:id/remote-statuses` fetch it signed by the shared instance actor, which follows some remote actors, and a server that filters its outbox by signer (Mastodon does) can hand that follower its followers-only and direct notes. Any local viewer would then read what the remote only authorised the instance actor to see, so `getActorPosts` drops every Create note — fetched, embedded, or resolved from a stored row — that `isPublicOrUnlisted` rejects, and every Announce whose ORIGINAL it rejects, whether that original was stored or fetched (a remote may boost its own followers-only post).
- **Live-outbox statuses are never persisted, so a status action or page that only reads must not
  assume a row.** `POST /api/v1/statuses/:id/translate` and the public status page
  (`app/(timeline)/[actor]/[status]/page.tsx`) read the stored row first and, when there is one,
  decide on it alone (`canActorReadStatus`, 404 if unreadable, no network call). Only an id with no
  row falls back to `fetchEphemeralRemoteStatus`
  (`lib/services/statuses/fetchEphemeralRemoteStatus.ts`), which fetches the note live with the
  instance signer and returns it **without storing it**: it refuses non-URL ids, local domains and
  domains the federation policy rejects (request URL and author), requires the fetched `id` to be
  same-origin with the requested URL and the author same-origin with that `id` (see [A Fetched
  Document's Own `id` Is Not Evidence](#agents-a-fetched-document-s-own-id-is-not-evidence)), and
  serves only public or unlisted notes. It uses `getNote` rather than `getRemoteStatus` so the
  author's server is not contacted before the attribution and visibility checks pass, then resolves
  the author. With `persistActor` (the default, which the translate route keeps) it records the
  author's actor row (`recordRemoteActorBestEffort`, as search-with-resolve does); with
  `persistActor: false` — what the status page passes for an anonymous visitor — it hydrates the
  author in memory only, through the same `getActorPerson`/`getActorProfileFromPerson` pair
  `getRemoteStatus` used, gated by the same origin and federation-policy checks and the read-only
  `confirmActorHandle`, so a visitor who is only reading writes no actor row, syncs no collection
  counts and queues no `VerifyProfileLinksJob`. Either way it attaches `status.actor`, canonicalises
  `status.actorId` to the resolved actor's id (an alias `attributedTo` on the same origin resolves
  to the canonical one) and content-detected language. On the status page the path-actor check
  covers stored rows too, not just live fetches: a status whose author is not the path actor — an
  Announce is accepted when either the announcer or the boosted original's actor matches, and the
  path actor's stored id is compared with the status's `actorId` whenever the path actor resolves,
  with the WebFinger-confirmed handle as the fallback only when it does not (a handle is
  case-insensitive and a renamed actor keeps its old one resolving, so the strings alone would
  accept a case-variant twin's post and reject a rename) — redirects to the verified author's
  canonical status path (`getStatusDetailPath`), except that a live-fetched status whose id differs
  from the requested URL answers 404 instead, because two inconsistent remote aliases would
  otherwise redirect to each other, and a canonical path equal to the one already requested (a
  stale row or case-variant twin for the handle) answers 404 rather than redirecting to itself.
  `generateMetadata` on the same page and `/api/oembed` answer 404 instead of redirecting, so a link
  unfurl cannot pair a local name with foreign content; `generateMetadata` only does so for a
  publicly readable status, because a non-public one has to answer exactly like an unstored one or
  the 404 would disclose that a private status URI is stored and who wrote it. The
  visibility gate (`canActorReadStatus`) runs before that redirect, so an unreadable status 404s
  without disclosing its author or canonical id, and an anonymous view passes no database to
  attachment enrichment, so it writes nothing. A `FederationPolicyUnavailableError` from any of
  those policy checks is not a 500: the
  page skips the live fetch; a signed-in viewer sees its loading state and the fetch job is
  queued as described above, and an anonymous visitor gets a 404.
- **The SQL scope is necessary but not sufficient — pair it with `canActorReadStatus`.** The recipients predicate matches a status's own audience and cannot see through a boost: an Announce is public while the status it boosts may not be. Every status-serving path does both (`GET /api/v1/accounts/:id/statuses`, the outbox route's `isStatusPubliclyReadable` pass, and now `getProfileData`).
- **A local profile also serves OTHER actors' statuses: the parents its replies preview.** `getProfileData` and `GET /api/v1/accounts/:id/statuses?format=activities_next` hand the page to `getTimelineContext` with the profile's viewer (`null` when signed out, never omitted: the parameter is required), which keeps a parent only if `filterReadableStatuses` lets that viewer read it, so a signed-out visitor or a stranger never gets a followers-only or direct parent's author, text, id or url (see Reply context in [architecture.md](architecture.md#client-component-patterns)).
- **A merged profile reads two actors, each with its own audience.** `readProfileStatuses` (`lib/services/profiles/mergedProfile.ts`) reads the profile and its Bluesky account each through `getActorStatuses` with the audience `resolveActorStatusesAudience` gives that actor, merges the two pages by `(createdAt, id)` (the keyset both page on, so the last row is a cursor for both), runs `canActorReadStatus` per status with the follower state of its own actor, and only then drops the Bluesky copy of a post the viewer may read (`dropGroupedBlueskyCopies`): filter first, then group, so a followers-only post is in All for a follower and absent for a stranger, and never pulls a copy in. Without a viewer, `getMergedBlueskyActor` answers only for a hosted account that is active (`isHostedBlueskyActorPublic`), and the Bluesky account's audience carries `includeHostedBluesky` (below).
- **A signed-out visitor's audience opts in to a hosted account's own Bluesky posts.** `resolveActorStatusesAudience` sets `includeHostedBluesky` with `publicOnly` for a missing viewer, and `getActorStatuses` / `getAttachmentsForActor` pass it to `publiclyReadableStatus` and to `actorVisibleStatusIds`' public branch, which then also admit a Bluesky post (never a boost) whose author is an account-owned Bluesky actor. The SQL cannot tell an active account from a suspended one, so every route that reads a Bluesky account for a signed-out visitor first asks `isHostedBlueskyActorPublic`, and `canActorReadStatus` asks it again per status author: React `cache` memoizes it in a page render, and a route handler (which has no React request scope) passes one `hostedBlueskyMemo` map through its loop, so a page of one hosted author costs one check. The ActivityPub outbox and collections, replies and their counts never pass the option (see Publicly Readable Status Ids).
- **One subquery decides both tables.** `actorVisibleStatusIds` (`lib/database/kysely/visibility/actorVisible.ts`) returns the actor's visible status ids, or `null` for the unfiltered mode; `getActorStatuses` filters `statuses.id` by it and `getAttachmentsForActor` filters `attachments.statusId` by it, so an attachment is withheld from exactly the viewers its post is. `actorVisible.test.ts` pins what it selects for every audience. Never scope one without the other — a gallery that outlives its timeline's filter leaks the same posts as image URLs.
- **Where a required argument fits, use it; `lib/database/statusVisibilityCallSites.test.ts` covers the case where it does not.** `getProfileData`'s viewer IS required (`currentActor: DomainActor | null`, and the options object with it, as for `getProfileIdentity`), so the compiler rejects an omission — which is what the original bug was — at every call site, including ones no directory scan would reach. The two database methods are the case a type cannot serve: their unfiltered mode is legitimate, so a required discriminant would make both honest callers restate an intent it still could not verify, and rewrite hundreds of existing calls. Those are enforced by the test instead: every call must state a visibility argument, spread or name a local object that carries one, or carry the `visibility-unfiltered` marker in a comment explaining why. It reads the AST rather than matching names — a name-based rule was defeated four times, by a `...maxIdScope` pagination cursor, by a decoy named for an audience carrying no viewer, by an aliased import that made a call site vanish entirely, and by `database?.getActorStatuses(…)`, whose optional chaining hid it from the walk. Its one documented blind spot is a default re-export, which needs cross-module resolution.
- **The gallery methods (`getGalleryMediaPage`, `getGallerySubjects`, `getGalleryLifeList`, `getGalleryMapPoints` in `lib/services/gallery/galleryQueries.ts`, and `getGalleryMediaByIds`) take a required `GalleryAudience` and have no fail-open mode.** `owner` is the only unfiltered audience; a viewer audience whose flags are all falsy is coerced to `publicOnly` in the gallery scope (`lib/database/kysely/visibility/galleryMedia.ts`), not by `toGalleryAudience` (which copies the flags through unchanged), so a caller that forgets them gets the public view, not everything. Do not loosen that database-layer coercion. Their attachment filter reuses `actorVisibleStatusIds`, so a photo is withheld from exactly the viewers its post is, and `getGalleryMediaByIds` re-applies the scope instead of trusting the ids it is given.
- **The gallery's place rule takes both its options, and no caller may default them.** `getPublicPlace(details, { hiddenLocations, hideThreatenedPlaces })` and the projection's `settings` pick (`showGear`, `hiddenLocations`, `hideThreatenedPlaces`) have no optional fields, and every `PublicPlaceInput` field is required, so a read path that selects a new column but forgets to pass it fails to compile instead of reading it as "no subject". The map builds its input with `toPublicPlaceInput(row)`, never by spreading `EMPTY_MEDIA_DETAILS` over a map row. Country counts and `firstPlaceName` are derived from the projected place, not from the stored `placeCountryCode`, for every non-owner audience.
- **The RSS feeds serve exactly what a signed-out visitor may read, and read no session.** `/@user.rss` (and `/users/user.rss`), `/@user/fitness.rss` and `/tags/tag.rss` are rewritten by the proxy to `app/api/rss/` and built in `lib/services/rss/`.
  - A profile feed exists only for an actor `hasPublicFeeds` (`lib/services/rss/feedActor.ts`) accepts: a local account's ActivityPub actor resolved by username on the requested domain (`headerHost`), not the federation signing actor or a reserved name, not suspended or on a disabled account, not unconfirmed, not scheduled for or in deletion and not moved away. Anything else is a 404; so is the fitness feed of a profile whose owner hides the Fitness tab. The page's `<link rel="alternate">` tags and its RSS links use the same test (`getProfileFeedUrl`; `getProfileFitnessFeedUrl` for the fitness feed, which also needs a public activity to list), so they never point at a 404.
  - Profile and fitness items come from `getActorStatuses({ publicOnly: true, excludeReblogs: true })` (the profile feed also `excludeReplies`, Mastodon's rule that keeps a reply in the actor's own thread; the fitness feed `onlyFitness`), each re-checked with `isStatusPubliclyReadable`: public and unlisted, never followers-only, direct, Bluesky or a boost.
  - The tag feed is Mastodon's tag RSS: `getStatusesByHashtag({ local: true, listedOnly: true })` — local authors, addressed `to` the public collection (never unlisted) — without silenced authors or any author `hasPublicFeeds` refuses (one batched `getActorsFromIds` per page), so a post never reaches it from an account whose own feed is a 404, for a name the tag page renders (`getHashtagPageName`, any script).
  - A post with a content warning shows only the warning (a fitness item is also titled with it, without the activity summary); content goes through the status sanitizer (`processStatusTextContent`) and is wrapped in CDATA with `]]>` split; every other value is XML-escaped. Links are absolute on the actor's own domain (`buildBaseURL`), including each relative `href`/`src` in an item's description (`absolutizeRelativeUrls`; `convertMarkdownText` links hashtags absolutely on the author's own domain, as `getStatusWireContent` does, and an older stored post can still carry a relative one).
  - A local username may contain dots, so a profile feed address is also an actor address: the proxy serves `/@river.rss` and `/users/river.rss` as the feed of `river` unless the `Accept` asks for ActivityPub or JSON, which gets the actor `river.rss` (a legacy row; `localUsernameSchema` refuses new names ending in `.rss`). A browser on `/@river.rss` gets the feed of `river`, or a 404 when there is no such feed, never the profile of `river.rss`. Responses are `application/rss+xml; charset=utf-8` with `Cache-Control: public, max-age=60, s-maxage=60` and `Vary` on the host headers, like the outbox root.

<a id="agents-publicly-readable-status-ids"></a>

### Publicly Readable Status Ids

- **There are two forms of this predicate, and the choice between them is measured rather than
  stylistic: correlated where a LIMIT bounds the rows, set-based where a COUNT has to touch every
  one.** `publiclyReadableStatus` (`lib/database/kysely/visibility/publiclyReadable.ts`) tests one
  row at a time, so an ordered index scan can early-terminate; `publiclyReadableStatusIds` (same
  file) materialises the readable ids as a set, which the planner must finish before `LIMIT` sees a
  single row.
  - `getActorStatuses({ publicOnly: true })` — the signed-out profile page and the outbox page —
    attached the set form and therefore cost the actor's ENTIRE public history on every page load:
    116.9ms / 25,066 buffers on production for 30 rows, and on a PostgreSQL 18.6 seed shaped like it
    (176,000 statuses, 14,900 actors, 435,500 recipients, an actor with 2,097 statuses of which
    1,889 are publicly readable and half are Announces) **33,308-33,311 buffers at limits of 20, 30
    and 40 alike** — the limit bounded nothing — against **325/476/573** correlated, and ~23ms
    against 0.46/0.63/0.74ms.
  - A deep page (cursor 1,500 rows back) is 33,311 / 22.0ms against 1,888 / 2.2ms: the cursor's `OR`
    spelling is a filter rather than an index start condition, so the correlated cost grows with
    page depth, but linearly instead of constant-and-huge.
  - **No index was added** — `statuses_actorId_idx` already serves the ordered scan (Index Scan
    Backward, plus an Incremental Sort for the `id DESC` tiebreak that index does not carry) and
    `recipients_actorId_statusId_idx` already serves the semi-join at `Heap Fetches: 0`.
  - A seed reproduces production's row counts, not its statistics; what it reproduces here is the
    PLAN — same parallel recursive CTE, same ~4,100 `recipients` index searches, same 1,889-row
    HashAggregate and pkey nested loop.
- **TWO call sites keep the set form, for two different measured reasons, and neither is an
  oversight to tidy up.** `getActorStatusesCount` keeps it because the correlated form costs one
  recursive-CTE instantiation per Announce row: a LIMIT amortises that over a page, a COUNT cannot
  amortise it at all, and on the seed it read 40% fewer buffers and still took three times as long
  (15,421 buffers / 54ms against 25,752 / 18ms).
  - `getRebloggedBy` keeps it for a sharper reason — it embeds its filtered reblog set **twice**,
    once as the `visible_reblogs` FROM subquery and again inside the correlated `NOT EXISTS` that
    dedupes to each actor's newest reblog, so a correlated predicate is re-evaluated per row PAIR
    while a materialised id set is computed once and shared.
  - Its candidate set is not this status's reblogs either: `reblogBase`'s legacy `originalStatusId
IS NULL` branch admits every pre-backfill Announce in the instance, so the correlated cost
    scales with instance-wide legacy Announce volume. Measured: **49,474 buffers / 33ms set-based
    against 11,383 / 415ms correlated** — four times fewer buffers and twelve times the wall clock.
    That one was shipped correlated and caught in review, which is why the shape test now pins it.
  - `getStatusReplies` and `getStatusRepliesCount` DID move: one status's replies are a small set
    and both forms measure the same (1,451 buffers / 1.1ms against 1,467 / 1.3ms; 1,448 / 1.1ms
    against 1,464 / 1.2ms).
  - **Being unlimited is not by itself disqualifying — `getStatusRepliesCount` is an unbounded COUNT
    on the correlated form. What costs is the number of evaluations.**
- **Do NOT add a "check depth 1 first, then recurse" fast path to the correlated form.** Spelling the common case as its own correlated `EXISTS` reads like an obvious win and is a disaster: PostgreSQL decorrelates it into a **hashed SubPlan**, sequentially scanning every non-Announce status in the instance and hashing every public recipient row to answer one page. On the seed that turned 476 buffers into 11,294 and 0.63ms into 82ms, and the count into 123ms. The recursive CTE resists that rewrite, which is the only reason the predicate reads as one branch instead of two. Both PostgreSQL and SQLite accept an outer column reference inside a subquery's recursive CTE.
- **The correlated form and `actorVisibleStatusIds`' public branch take an opt-in `includeHostedBluesky`, and the default compiles to exactly the SQL measured above.** Decision 3 lets a signed-out visitor read a hosted account's own Bluesky posts; the option widens only the outer row's `network IS NULL` test to `network IS NULL OR (a Bluesky non-boost row whose author is an account-owned Bluesky actor)` (`hostedBlueskyPost`), and leaves the announce chain alone, so a boost of a Bluesky post stays out either way. It is set only by `resolveActorStatusesAudience` for a missing viewer (the profile's statuses and media); the outbox, `replies`, their counts and every other ActivityPub collection call these with the default, so no Bluesky id reaches federation. `statusReadableSql.test.ts` pins the default byte for byte and the opted-in SQL as that one replacement, and `publiclyReadableStatusQueryShape.test.ts` checks the opted-in page stays correlated. Measured with `EXPLAIN (ANALYZE, BUFFERS)` on a local PostgreSQL 17.11 seeded to production's shape (176,000 statuses, 14,900 actors, ~440,000 recipients, a profile with 2,097 statuses half of them Announces, plus 20,300 Bluesky posts of which 300 are a hosted account's): the signed-out profile page reads **209/308/412 buffers at limits of 20/30/40 with the option and without it alike** (5,281 either way for a page 1,500 rows back), because `network IS NULL` decides every fediverse row and the author test is a hashed SubPlan that never runs; the hosted account's own page reads 141/191/241, the author test once (3–6 buffers). The actor-scoped set form (`actorVisibleStatusIds`, the Media tab) binds the author as a value (`hostedBlueskyPost`'s `authorId`), so its test is one InitPlan of 3 buffers; correlated per row it cost 900 of that 300-post account's 3,625 buffers. No index was added: a partial index on `actors (id) WHERE network = 'bluesky' AND "accountId" IS NOT NULL` only saved those per-row probes, which binding the author already removes.
- **`publiclyReadableStatusQueryShape.test.ts` pins which form each call site uses, and it is the only thing that would catch a swap in either direction.** Putting `getActorStatuses` back on the set form (`where('statuses.id', 'in', publiclyReadableStatusIds(…))`) leaves every test in the `status*.test.ts` files (the `getActorStatuses` ones are in `statusActorQueries.test.ts` and `statusReadQueries.test.ts`) and the whole `publiclyReadable.test.ts` suite green — the two forms select identical rows, which is the point — and fails exactly the two assertions that read the SQL. It pins the set form for `getActorStatusesCount` and `getRebloggedBy` the same way. Separately, `publiclyReadableStatusCallSites.test.ts` asserts each `publicOnly` call site actually drops a followers-only row: deleting the filter outright from `getStatusReplies`, `getStatusRepliesCount` or `getRebloggedBy` used to leave the entire suite green. `getStatusRepliesCount` is the one with no backstop — the ActivityPub route handlers re-filter `getStatusReplies`'s array with `isStatusPubliclyReadable`, but the count flows straight into the replies collection's `totalItems`. For `getActorStatuses` the distinguishing fixture is a **public boost of a followers-only note**: the recipients-only fallback returns it and only the announce chain drops it.
- **The anonymous feeds that unwrap boosts use the correlated form too: the local public timeline (`localPublicStatusesQuery` in `lib/database/domains/timeline/localPublic.ts` — the logged-out landing, its threshold count and `/api/v1/timelines/public`).** Each checked only the row's OWN recipients, so a public boost of a followers-only or direct note passed and was hydrated and rendered in full. The local feed keeps its `to: Public` test — that is what "listed" means there — and adds the predicate for the announce chain. Measured on a PostgreSQL 17 seed (200,000 statuses, a fifth of them Announces, 230,000 recipients), the plan keeps its shape — `Index Scan Backward using statuses_reply_created_idx` early-terminating under `Limit`, the chain a correlated SubPlan evaluated only for Announce rows, no hashed SubPlan — at 177/364 buffers for limits of 20/40 against 66/129 before, and the landing's `limit` count at 92 against 18. `getMastodonStatus` additionally drops an Announce whose original the viewer cannot read, which covers the Mastodon-API surfaces whose queries do not follow the chain (home, lists).
- **The reply counter and the hashtag counter count only publicly addressed statuses, because anonymous surfaces serve them.** `CounterKey.totalReply` is `replies_count` on every Mastodon status entity, including the unauthenticated public timeline, and `CounterKey.totalHashtag` is the post count on the logged-out `/tags/<tag>` page; counting followers-only and direct statuses made a private reply, or a private post's tag, observable as a number. Mastodon counts only `distributable?` (public or unlisted) replies too. `quotes_count` follows the same rule for accepted quotes, where Mastodon counts private ones as well; it is no counter but a query over `status_quotes` and `recipients` (`getStatusQuotesCounts`), so an edit, a revocation or a deletion needs no bookkeeping. The rule is `isPubliclyAddressed` (`lib/database/domains/status/status.ts`) at create time — `updateStatusCounters` for replies, the `increaseHashtagCounter` callers in `createNote`, `createNoteJob` and `createPollJob` for tags — and every edit and reversal mirrors it: `updateNote` and `updateNoteJob` both move hashtag counters through `syncHashtagCounters` (`lib/services/statuses/hashtagCounters.ts`) with `isPubliclyAddressed`, by the multiset diff only on publicly addressed notes, `deleteStatus` and `deleteActorData` read `selectPubliclyAddressedStatusIds` (`lib/database/domains/status/deletion.ts`) **before** the recipient rows go, and `updateNoteVisibility` moves both counters when an edit crosses the public line. A reply stored before its parent (an inbound reply ahead of the thread backfill, or a walked reply) moves no counter, since its parent cannot be resolved yet, so creating a note or poll seeds its own reply counter from the publicly addressed replies already stored that name it by id or url (`seedReplyCounterFromStoredReplies` in `lib/database/domains/status/writes.ts`), skipping a reference that already resolved to another stored status (those were counted there); deleting such a reply then decrements a count it is part of. Every decrement clamps at 0. Counters written before this rule were not recounted — they stay as high as the private statuses already made them, and nothing decrements those any more.
- **`actors.lastStatusAt` is public too — it is the account's `last_status_at` and the directory's `order=active` — so a direct status never advances it**, on create (`updateStatusCounters`) or when a delete recomputes it (`recomputeActorsLastStatusAt` takes the newest status addressed to the public collection or a followers collection). Followers-only posts still count, as in Mastodon. The author profile a status embeds (`getStatusActorProfile` in `lib/database/domains/status/rows.ts`) carries `lastStatusAt: null`: nothing renders it there, and public pages serialize statuses whole, which would otherwise date the newest followers-only post to the millisecond. Existing values were not recomputed. **Known residual: `statuses_count` still counts direct statuses.** `CounterKey.totalStatus` — served publicly as `statuses_count` — is incremented for every status, direct included, so polling it can still time a direct message to the polling interval; Mastodon skips direct statuses there too. Closing it is not a one-line gate: the create path (`updateStatusCounters`), the status-delete path (`applyStatusDeletionCounterAdjustments`) and the actor-deletion bulk decrement in `lib/database/domains/actor/deletion.ts` must all apply the same rule, and every stored counter would need a recount, so it is left for its own change rather than gated on create alone, which would make deletes under-count (decrementing a counter the create never incremented, clamped at 0).
- **There is no counter for the public status count, and there cannot be one.** `getActorStatusesCount({ publicOnly: true })` — the ActivityPub outbox's `totalItems` — is the one status count that is computed rather than read from `counters`. An Announce is publicly readable only while the status it boosts still is, and that status belongs to a **different** actor, whose visibility edits and deletes never touch this actor's rows. So a stored `total-public-status:<actorId>` would need fan-out from every other actor's writes to stay exact. The plain total (`publicOnly: false`) has no such dependency and does read `CounterKey.totalStatus`.
- **What cannot be a counter can still be cached for a minute: the outbox root serves `totalItems`
  through `getCachedActorPublicStatusesCount` (`lib/services/statuses/actorPublicStatusesCount.ts`)
  and sends `Cache-Control: public, max-age=60, s-maxage=60`.**
  - The count above is ~100–160ms of CPU over the actor's whole public history, and nothing
    deduplicated it: on 2026-08-25 a burst of 530 outbox root fetches in 11 minutes each recomputed
    it and queued behind one another on a 1-vCPU Cloud SQL instance, taking the query's **average
    wall time to 899ms against ~150ms of real work** — the executions were waiting for CPU, not
    doing more of it (~4 CPU-sec/sec demand against a capacity of 1; no IO wait, no lock wait).
  - A count that lags by up to a minute is within what the collection already promises, since the
    paragraph above is exactly the argument that it cannot be exact anyway.
  - **The cache bounds a burst in two ways and needs both**: the TTL bounds requests arriving after
    a count is computed, and caching the PROMISE collapses the ones arriving while it still runs —
    at ~150ms a count, a real share of them.
  - **Do not drop the concurrent-miss collapsing on the grounds that the CDN absorbs bursts.** That
    was assumed once and does not hold: a shared cache may key on headers that differ per request,
    and a signed server-to-server fetch — what federation actually sends — carries several, so each
    takes its own entry and collapses into nothing. llun.dev's CloudFront policy keyed on
    `Signature` and `Date` when this was written, but that config lives outside this repo and
    nothing here can verify it stays that way, which is the point — whether a given deployment's
    cache collapses a burst is a property of its configuration, not of this response.
  - An unauthenticated caller can also vary an ignored query parameter to the same effect. The
    origin must survive a burst alone; the header is a third layer, not the load-bearing one.
  - Caching the promise rather than the resolved count is also what keeps this to ONE map with no
    in-flight bookkeeping and no reasoning about which settles first.
  - Errors are never cached: a rejection removes the entry, and every waiter sees it rather than
    hanging.
  - Keyed `WeakMap<Database, Map<actorId, …>>` — per database so the production singleton caches
    while each test's throwaway resolves independently, per actor because one instance serves
    several including the headless signing actor, and **bounded**, because entries expire but
    nothing sweeps them and remote servers choose which actors get fetched.
- **The outbox root's cacheability is a per-branch, per-header decision, and both branches state it.** The header is on the **root only**; `?page=true` sends an explicit `Cache-Control: no-store` rather than relying on the ABSENCE of a header — its `orderedItems` reflects live per-status visibility, so a status hidden mid-window must stop being served at once, and omitting the header asserts nothing, it just defers to whatever the cache in front does with an unlabelled 200. The root also **`Vary`s on `x-activity-next-host`, `x-forwarded-host`, `Host` and `Origin`**, which is not decoration: `headerHost` trusts the two custom headers ahead of `Host`, so on a multi-domain instance the same path serves a different actor — different `id`, `first`, `last` and count — per header, and a shared cache that forwarded them without keying on them would serve one domain's collection for another's. `Origin` is there because `getCORSHeaders` reflects it into `Access-Control-Allow-Origin`. `activityPubResponse` grew an `additionalHeaders` pass-through for all of this. It **appends**, which cuts both ways: `Vary` is a list header so a caller's entry correctly joins the `Accept` it already sends, while `Content-Type` is single-valued and a second one corrupts it into `a/b, c/d` — pass `contentType` for that. A CDN still only honours any of these if its cache key includes them.
- **Count straight off `publiclyReadableStatusIds` when the outer query adds nothing beyond the subquery's own scoping — but check that it doesn't first.** `getActorStatusesCount` was `where actorId = ? and id in (<subquery>)`, and the subquery is already scoped to that actor's statuses, so the outer half re-applied a settled predicate at one `statuses_pkey` lookup per returned id plus a sort for the `COUNT(DISTINCT)`: 7,884 of 37,731 shared buffers on a PostgreSQL 18 seed shaped like production (500k statuses, an actor with 2,000 of them, half Announces). **`getStatusRepliesCount` is deliberately NOT that case and must keep its outer query** — the reason is recorded at that filter in `lib/database/domains/status/reads.ts`, and `lib/database/domains/status/statusReadableSql.test.ts` pins it with a row no writer can produce, because dropping the filter moves no number anyone can observe.
- **The announce chain is followed through one pointer column, `COALESCE("originalStatusId", content)`, not an `OR` of the two forms.** Modern Announce rows set both; legacy rows only ever wrote the original's id into `content`. Spelling that as `originalStatusId = id OR (originalStatusId IS NULL AND content = id)` makes PostgreSQL build a `BitmapOr` of two `statuses_pkey` probes per row, and forces the recursion's working table to carry the wide `content` text for every row — including the Notes that never follow a pointer. The `CASE` guard on `type` is what keeps a Note's body out of that column. Together with the point above: **37,731 → 27,018 buffers and 71 → 36 ms** for the count, 37,734 → 34,905 buffers for the outbox page. `publiclyReadable.ts` builds the pointer in one `announceOriginalPointer` helper for both of its forms; `actorVisibleStatusIds` (`actorVisible.ts`) spells the same `CASE` in a copy of its own, so change the two together.
- **The pointer's `COALESCE` order and the inlined `'Announce'` literal are pinned by compiled-SQL assertions (`statusReadableSql.test.ts`), because getting either wrong still produces a query that runs.** The pointer is documented at `announceOriginalPointer` in `lib/database/kysely/visibility/publiclyReadable.ts`. What the tests add: `COALESCE("originalStatusId", content)` must keep that precedence, since the `20260517000000_add_status_original_status_id` migration backfilled `originalStatusId` by JSON-parsing `content` and left the raw body behind, so migrated rows hold two different non-null strings and only `originalStatusId` names the boosted status — yet `createAnnounce` writes the two identically, so no fixture built through the normal path can tell the orders apart. Both spellings return a plausible number, so a behaviour test needs a **hand-written** row where the two columns disagree.
