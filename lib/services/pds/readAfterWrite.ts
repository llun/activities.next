import type { Keypair } from '@atproto/crypto'
import { lexToJson } from '@atproto/lex-json'
import { cborToLexRecord } from '@atproto/repo'
import { AtUri } from '@atproto/syntax'

import type { Database } from '@/lib/database/types'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { isRecord } from '@/lib/utils/typeGuards'

import { INVALID_HANDLE } from './reads'
import { fetchAtprotoService } from './serviceAuth'

const PROFILE_COLLECTION = 'app.bsky.actor.profile'
const POST_COLLECTION = 'app.bsky.feed.post'
const MAX_LOCAL_RECORDS = 10
const MAX_LOCAL_RECORD_BYTES = 2 * 1024 * 1024
const MAX_QUOTED_POST_URIS = 25
const RECORD_EMBED_MAX_BYTES = 1024 * 1024
const RECORD_EMBED_TIMEOUT_MS = 10_000
// Each patch makes at most this many AppView calls (one more is the answer
// being patched), whatever the local records quote or reply to.
const MAX_APPVIEW_CALLS = 12
// The longest at-uri the AppView is asked about (the AT URI length limit).
const MAX_AT_URI_LENGTH = 8 * 1024

const READ_AFTER_WRITE_NSIDS = new Set([
  'app.bsky.actor.getProfile',
  'app.bsky.actor.getProfiles',
  'app.bsky.feed.getTimeline',
  'app.bsky.feed.getAuthorFeed',
  'app.bsky.feed.getActorLikes',
  'app.bsky.feed.getPostThread'
])

// app.bsky.feed.getPostThreadV2 is not patched, as on Bluesky's PDS.

export const isReadAfterWriteNsid = (nsid: string): boolean =>
  READ_AFTER_WRITE_NSIDS.has(nsid)

type JsonRecord = Record<string, unknown>

type LocalRecordDescript = {
  uri: string
  cid: string
  indexedAt: string
  indexedAtMs: number
  record: JsonRecord
}

type LocalRecords = {
  profile: LocalRecordDescript | null
  posts: LocalRecordDescript[]
}

export type PatchReadAfterWriteInput = {
  database: Database
  did: string
  nsid: string
  search: string
  pdsHostname: string
  rev: string
  body: string
  appView: { origin: string; did: string }
  keypair: Pick<Keypair, 'sign'>
  /** The upstream status code; only a 400 getPostThread NotFound is patched. */
  status?: number
  now?: number
}

export type PatchReadAfterWriteResult = {
  body: string
  lag: number
  /** 200 when a 400 NotFound was answered locally; absent otherwise. */
  status?: number
}

const getBlobUrl = (hostname: string, did: string, cid: string): string =>
  `https://${hostname}/xrpc/com.atproto.sync.getBlob?did=${encodeURIComponent(did)}&cid=${encodeURIComponent(cid)}`

const extractBlobCid = (blob: unknown): string | undefined => {
  if (!isRecord(blob)) return undefined
  if (isRecord(blob.ref) && typeof blob.ref.$link === 'string') {
    return blob.ref.$link
  }
  if (typeof blob.cid === 'string') {
    return blob.cid
  }
  return undefined
}

const decodeRecordBlock = (
  did: string,
  cid: string,
  bytes: Buffer
): JsonRecord | null => {
  try {
    const decoded = lexToJson(cborToLexRecord(bytes))
    return isRecord(decoded) ? decoded : null
  } catch {
    logger.info({
      message: 'Skipping unreadable PDS record block during read-after-write',
      did,
      cid
    })
    return null
  }
}

const extractQuotedPostUri = (record: JsonRecord): string | null => {
  const embed = record.embed
  if (!isRecord(embed) || typeof embed.$type !== 'string') return null
  let uri: unknown
  if (embed.$type === 'app.bsky.embed.record' && isRecord(embed.record)) {
    uri = embed.record.uri
  } else if (
    embed.$type === 'app.bsky.embed.recordWithMedia' &&
    isRecord(embed.record) &&
    isRecord(embed.record.record)
  ) {
    uri = embed.record.record.uri
  }
  if (typeof uri !== 'string') return null
  try {
    return new AtUri(uri).collection === POST_COLLECTION ? uri : null
  } catch {
    return null
  }
}

const toRecordEmbedPostView = (post: JsonRecord): JsonRecord => ({
  $type: 'app.bsky.embed.record#viewRecord',
  uri: post.uri,
  cid: post.cid,
  author: post.author,
  value: post.record,
  ...(post.labels !== undefined ? { labels: post.labels } : {}),
  ...(post.embed !== undefined ? { embeds: [post.embed] } : {}),
  indexedAt: post.indexedAt
})

const loadLocalRecordsSinceRev = async (
  database: Database,
  did: string,
  sinceRev: string
): Promise<LocalRecords> => {
  const [profileCandidate, postRows] = await Promise.all([
    database.getPdsRecord({
      did,
      collection: PROFILE_COLLECTION,
      rkey: 'self'
    }),
    database.listPdsRecordsSinceRev({
      did,
      sinceRev,
      collections: [POST_COLLECTION],
      limit: MAX_LOCAL_RECORDS
    })
  ])

  const profileRow =
    profileCandidate && profileCandidate.repoRev > sinceRev
      ? profileCandidate
      : null
  // Append profile last so the reverse budget walk counts it before posts.
  const relevant = profileRow ? [...postRows, profileRow] : postRows
  if (relevant.length === 0) return { profile: null, posts: [] }

  const sizeRows = await database.getPdsBlockSizes({
    did,
    cids: relevant.map((row) => row.cid)
  })
  const sizeByCid = new Map(sizeRows.map((row) => [row.cid, row.byteLength]))

  // Walk newest-first so the latest records stay within the 2 MiB budget.
  const selected: typeof relevant = []
  let plannedBytes = 0
  for (let i = relevant.length - 1; i >= 0; i--) {
    const row = relevant[i]
    const blockBytes = sizeByCid.get(row.cid)
    if (blockBytes === undefined) continue
    if (plannedBytes + blockBytes > MAX_LOCAL_RECORD_BYTES) continue
    selected.push(row)
    plannedBytes += blockBytes
  }
  if (selected.length === 0) return { profile: null, posts: [] }
  selected.reverse()

  const blocks = await database.getPdsBlocks({
    did,
    cids: selected.map((row) => row.cid)
  })
  const blockByCid = new Map(blocks.map((block) => [block.cid, block.bytes]))

  let profile: LocalRecordDescript | null = null
  const posts: LocalRecordDescript[] = []

  for (const row of selected) {
    const bytes = blockByCid.get(row.cid)
    if (!bytes) continue
    const record = decodeRecordBlock(did, row.cid, bytes)
    if (!record) continue
    const descript: LocalRecordDescript = {
      uri: AtUri.make(did, row.collection, row.rkey).toString(),
      cid: row.cid,
      indexedAt: new Date(row.indexedAt).toISOString(),
      indexedAtMs: row.indexedAt,
      record
    }
    if (row.collection === PROFILE_COLLECTION) {
      profile = descript
    } else {
      posts.push(descript)
    }
  }

  return { profile, posts }
}

const getLocalLag = (local: LocalRecords, now: number): number => {
  let oldest: number | undefined = local.profile?.indexedAtMs
  for (const post of local.posts) {
    if (oldest === undefined || post.indexedAtMs < oldest) {
      oldest = post.indexedAtMs
    }
  }
  if (oldest === undefined) return 0
  return Math.max(0, Math.round(now - oldest))
}

class LocalViewer {
  private profileBasicPromise: Promise<JsonRecord | null> | null = null
  private repoHandlePromise: Promise<string | null> | null = null
  private quotedPostViews = new Map<string, JsonRecord | null>()
  private quotedPostsPrefetched = false
  private appViewJson = new Map<string, Promise<JsonRecord | null>>()

  constructor(
    private readonly database: Database,
    readonly did: string,
    private readonly pdsHostname: string,
    private readonly appView: { origin: string; did: string },
    private readonly keypair: Pick<Keypair, 'sign'>,
    private readonly localProfile: JsonRecord | null,
    // The account's posts written after the rev, within the 2 MiB budget.
    private readonly localPosts: LocalRecordDescript[] = []
  ) {}

  getImageUrl(cid: string): string {
    return getBlobUrl(this.pdsHostname, this.did, cid)
  }

  async getRepoHandle(): Promise<string | null> {
    if (!this.repoHandlePromise) {
      this.repoHandlePromise = this.database
        .getPdsRepo({ did: this.did })
        .then((repo) => repo?.handle ?? null)
    }
    return this.repoHandlePromise
  }

  async getProfileBasic(): Promise<JsonRecord | null> {
    if (!this.profileBasicPromise) {
      this.profileBasicPromise = this.loadProfileBasic()
    }
    return this.profileBasicPromise
  }

  private async loadProfileBasic(): Promise<JsonRecord | null> {
    const repo = await this.database.getPdsRepo({ did: this.did })
    if (!repo) return null

    let profileRecord = this.localProfile
    if (!profileRecord) {
      const row = await this.database.getPdsRecord({
        did: this.did,
        collection: PROFILE_COLLECTION,
        rkey: 'self'
      })
      if (row) {
        const blocks = await this.database.getPdsBlocks({
          did: this.did,
          cids: [row.cid]
        })
        if (blocks[0]) {
          profileRecord = decodeRecordBlock(this.did, row.cid, blocks[0].bytes)
        }
      }
    }

    const avatarCid = extractBlobCid(profileRecord?.avatar)
    return {
      did: this.did,
      handle: repo.handle ?? INVALID_HANDLE,
      ...(typeof profileRecord?.displayName === 'string'
        ? { displayName: profileRecord.displayName }
        : {}),
      ...(typeof profileRecord?.pronouns === 'string'
        ? { pronouns: profileRecord.pronouns }
        : {}),
      ...(avatarCid ? { avatar: this.getImageUrl(avatarCid) } : {})
    }
  }

  updateProfileViewBasic(view: JsonRecord, record: JsonRecord): JsonRecord {
    const avatarCid = extractBlobCid(record.avatar)
    return {
      ...view,
      displayName:
        typeof record.displayName === 'string' ? record.displayName : undefined,
      pronouns:
        typeof record.pronouns === 'string' ? record.pronouns : undefined,
      avatar: avatarCid ? this.getImageUrl(avatarCid) : undefined
    }
  }

  updateProfileView(view: JsonRecord, record: JsonRecord): JsonRecord {
    return {
      ...this.updateProfileViewBasic(view, record),
      description:
        typeof record.description === 'string' ? record.description : undefined
    }
  }

  updateProfileDetailed(view: JsonRecord, record: JsonRecord): JsonRecord {
    const bannerCid = extractBlobCid(record.banner)
    const pinnedPost =
      isRecord(record.pinnedPost) &&
      typeof record.pinnedPost.uri === 'string' &&
      typeof record.pinnedPost.cid === 'string'
        ? { uri: record.pinnedPost.uri, cid: record.pinnedPost.cid }
        : undefined
    return {
      ...this.updateProfileView(view, record),
      banner: bannerCid ? this.getImageUrl(bannerCid) : undefined,
      pinnedPost
    }
  }

  async getPost(
    descript: LocalRecordDescript,
    allowLocalQuote = true
  ): Promise<JsonRecord | null> {
    const author = await this.getProfileBasic()
    if (!author) return null
    const embed = descript.record.embed
      ? await this.formatPostEmbed(descript.record.embed, allowLocalQuote)
      : undefined
    return {
      uri: descript.uri,
      cid: descript.cid,
      likeCount: 0,
      replyCount: 0,
      repostCount: 0,
      quoteCount: 0,
      author,
      record: descript.record,
      ...(embed !== undefined ? { embed } : {}),
      indexedAt: descript.indexedAt
    }
  }

  async formatPostEmbed(
    embed: unknown,
    allowLocalQuote = true
  ): Promise<JsonRecord | undefined> {
    if (!isRecord(embed) || typeof embed.$type !== 'string') return undefined
    switch (embed.$type) {
      case 'app.bsky.embed.images':
        return this.formatImageEmbed(embed)
      case 'app.bsky.embed.external':
        return this.formatExternalEmbed(embed)
      case 'app.bsky.embed.gallery':
        return this.formatGalleryEmbed(embed)
      case 'app.bsky.embed.record':
        return this.formatRecordEmbed(embed, allowLocalQuote)
      case 'app.bsky.embed.recordWithMedia':
        return this.formatRecordWithMediaEmbed(embed, allowLocalQuote)
      default:
        // Video and unknown embeds are left out of patched posts.
        return undefined
    }
  }

  private formatImageEmbed(embed: JsonRecord): JsonRecord | undefined {
    if (!Array.isArray(embed.images)) return undefined
    const images: JsonRecord[] = []
    for (const img of embed.images) {
      if (!isRecord(img)) continue
      const cid = extractBlobCid(img.image)
      if (!cid) continue
      const url = this.getImageUrl(cid)
      images.push({
        thumb: url,
        fullsize: url,
        alt: typeof img.alt === 'string' ? img.alt : '',
        ...(isRecord(img.aspectRatio) ? { aspectRatio: img.aspectRatio } : {})
      })
    }
    return {
      $type: 'app.bsky.embed.images#view',
      images
    }
  }

  private formatGalleryEmbed(embed: JsonRecord): JsonRecord | undefined {
    if (!Array.isArray(embed.items)) return undefined
    // The AppView trims to its soft limit of 10 before skipping unknown items.
    const items: JsonRecord[] = []
    for (const item of embed.items.slice(0, 10)) {
      if (!isRecord(item) || item.$type !== 'app.bsky.embed.gallery#image') {
        continue
      }
      const cid = extractBlobCid(item.image)
      if (!cid) continue
      const url = this.getImageUrl(cid)
      items.push({
        $type: 'app.bsky.embed.gallery#viewImage',
        thumbnail: url,
        fullsize: url,
        alt: typeof item.alt === 'string' ? item.alt : '',
        ...(isRecord(item.aspectRatio) ? { aspectRatio: item.aspectRatio } : {})
      })
    }
    return {
      $type: 'app.bsky.embed.gallery#view',
      items
    }
  }

  private formatExternalEmbed(embed: JsonRecord): JsonRecord | undefined {
    if (!isRecord(embed.external)) return undefined
    const { uri, title, description, thumb } = embed.external
    if (
      typeof uri !== 'string' ||
      typeof title !== 'string' ||
      typeof description !== 'string'
    ) {
      return undefined
    }
    const thumbCid = extractBlobCid(thumb)
    return {
      $type: 'app.bsky.embed.external#view',
      external: {
        uri,
        title,
        description,
        ...(thumbCid ? { thumb: this.getImageUrl(thumbCid) } : {})
      }
    }
  }

  private async formatRecordEmbed(
    embed: JsonRecord,
    allowLocalQuote = true
  ): Promise<JsonRecord | undefined> {
    if (!isRecord(embed.record) || typeof embed.record.uri !== 'string') {
      return undefined
    }
    const uri = embed.record.uri
    const cid =
      typeof embed.record.cid === 'string' ? embed.record.cid : undefined
    const view = await this.fetchRecordEmbedView(uri, cid, allowLocalQuote)
    return {
      $type: 'app.bsky.embed.record#view',
      record: view ?? {
        $type: 'app.bsky.embed.record#viewNotFound',
        uri,
        notFound: true
      }
    }
  }

  // The same call is made once per patch, and calls past MAX_APPVIEW_CALLS
  // are not made at all (null, as for a failed call).
  fetchAppViewJson(lxm: string, query: string): Promise<JsonRecord | null> {
    const key = `${lxm}${query}`
    const cached = this.appViewJson.get(key)
    if (cached) return cached
    if (this.appViewJson.size >= MAX_APPVIEW_CALLS) {
      logger.warn({
        message: 'Read-after-write patch reached its AppView call limit',
        did: this.did,
        lxm
      })
      return Promise.resolve(null)
    }
    const pending = this.callAppViewJson(lxm, query)
    this.appViewJson.set(key, pending)
    return pending
  }

  private async callAppViewJson(
    lxm: string,
    query: string
  ): Promise<JsonRecord | null> {
    try {
      const res = await fetchAtprotoService({
        origin: this.appView.origin,
        path: `/xrpc/${lxm}${query}`,
        method: 'GET',
        headers: { accept: 'application/json' },
        auth: {
          keypair: this.keypair,
          iss: this.did,
          aud: this.appView.did,
          lxm
        },
        maxBodyBytes: RECORD_EMBED_MAX_BYTES,
        timeoutInMilliseconds: RECORD_EMBED_TIMEOUT_MS
      })
      if (res.statusCode !== 200 || res.bodyTruncated) return null
      const parsed: unknown = JSON.parse(res.body)
      return isRecord(parsed) ? parsed : null
    } catch {
      return null
    }
  }

  // Every quote any local post makes, the given posts' first, in one getPosts:
  // a locally built own quote can quote a post outside the given ones.
  async prefetchQuotedPosts(posts: LocalRecordDescript[]): Promise<void> {
    this.quotedPostsPrefetched = true
    const uris: string[] = []
    const seen = new Set<string>()
    for (const post of [...posts, ...this.localPosts]) {
      const uri = extractQuotedPostUri(post.record)
      if (!uri || seen.has(uri) || this.quotedPostViews.has(uri)) continue
      if (uri.length > MAX_AT_URI_LENGTH) continue
      seen.add(uri)
      uris.push(uri)
      if (uris.length >= MAX_QUOTED_POST_URIS) break
    }
    if (uris.length === 0) return

    const query = `?${uris.map((uri) => `uris=${encodeURIComponent(uri)}`).join('&')}`
    const data = await this.fetchAppViewJson('app.bsky.feed.getPosts', query)
    const returned = new Map<string, JsonRecord>()
    if (data && Array.isArray(data.posts)) {
      for (const post of data.posts) {
        if (isRecord(post) && typeof post.uri === 'string') {
          returned.set(post.uri, toRecordEmbedPostView(post))
        }
      }
    }
    for (const uri of uris) {
      this.quotedPostViews.set(uri, returned.get(uri) ?? null)
    }
  }

  private async fetchRecordEmbedView(
    uri: string,
    cid: string | undefined,
    allowLocalQuote = true
  ): Promise<JsonRecord | null> {
    if (uri.length > MAX_AT_URI_LENGTH) return null
    let collection: string
    try {
      collection = new AtUri(uri).collection
    } catch {
      return null
    }

    if (collection === POST_COLLECTION) {
      const view = await this.fetchQuotedPostView(uri)
      if (view) return view
      return allowLocalQuote ? this.buildOwnQuotedPostView(uri, cid) : null
    }

    if (collection === 'app.bsky.feed.generator') {
      const data = await this.fetchAppViewJson(
        'app.bsky.feed.getFeedGenerator',
        `?feed=${encodeURIComponent(uri)}`
      )
      if (!data || !isRecord(data.view)) return null
      return {
        ...data.view,
        $type: 'app.bsky.feed.defs#generatorView'
      }
    }

    if (collection === 'app.bsky.graph.list') {
      const data = await this.fetchAppViewJson(
        'app.bsky.graph.getList',
        `?list=${encodeURIComponent(uri)}`
      )
      if (!data || !isRecord(data.list)) return null
      return {
        ...data.list,
        $type: 'app.bsky.graph.defs#listView'
      }
    }

    if (collection === 'app.bsky.graph.starterpack') {
      const data = await this.fetchAppViewJson(
        'app.bsky.graph.getStarterPack',
        `?starterPack=${encodeURIComponent(uri)}`
      )
      if (!data || !isRecord(data.starterPack)) return null
      const sp = data.starterPack
      return {
        $type: 'app.bsky.graph.defs#starterPackViewBasic',
        uri: sp.uri,
        cid: sp.cid,
        record: sp.record,
        creator: sp.creator,
        indexedAt: sp.indexedAt,
        ...(sp.listItemCount !== undefined
          ? { listItemCount: sp.listItemCount }
          : {}),
        ...(sp.joinedWeekCount !== undefined
          ? { joinedWeekCount: sp.joinedWeekCount }
          : {}),
        ...(sp.joinedAllTimeCount !== undefined
          ? { joinedAllTimeCount: sp.joinedAllTimeCount }
          : {}),
        ...(sp.labels !== undefined ? { labels: sp.labels } : {})
      }
    }

    return null
  }

  private async fetchQuotedPostView(uri: string): Promise<JsonRecord | null> {
    if (this.quotedPostViews.has(uri)) {
      return this.quotedPostViews.get(uri) ?? null
    }
    if (this.quotedPostsPrefetched) return null
    const data = await this.fetchAppViewJson(
      'app.bsky.feed.getPosts',
      `?uris=${encodeURIComponent(uri)}`
    )
    const post =
      data && Array.isArray(data.posts) && isRecord(data.posts[0])
        ? data.posts[0]
        : null
    return post ? toRecordEmbedPostView(post) : null
  }

  // A quote of the account's own post the AppView has not indexed yet: one of
  // its posts written after the rev (so never one the AppView has and holds
  // back), and the very version the quote names. One level only: its own
  // embeds never build another local quote.
  private async buildOwnQuotedPostView(
    uri: string,
    cid: string | undefined
  ): Promise<JsonRecord | null> {
    const descript = this.localPosts.find(
      (post) => post.uri === uri && post.cid === cid
    )
    if (!descript) return null
    const post = await this.getPost(descript, false)
    return post ? toRecordEmbedPostView(post) : null
  }

  private async formatRecordWithMediaEmbed(
    embed: JsonRecord,
    allowLocalQuote = true
  ): Promise<JsonRecord | undefined> {
    if (!isRecord(embed.media) || !isRecord(embed.record)) return undefined
    const media =
      embed.media.$type === 'app.bsky.embed.images'
        ? this.formatImageEmbed(embed.media)
        : embed.media.$type === 'app.bsky.embed.external'
          ? this.formatExternalEmbed(embed.media)
          : embed.media.$type === 'app.bsky.embed.gallery'
            ? this.formatGalleryEmbed(embed.media)
            : undefined
    if (!media) return undefined

    const record = await this.formatRecordEmbed(embed.record, allowLocalQuote)
    if (!record) return undefined
    return {
      $type: 'app.bsky.embed.recordWithMedia#view',
      record,
      media
    }
  }

  async formatAndInsertPostsInFeed(
    feed: unknown[],
    posts: LocalRecordDescript[]
  ): Promise<{ feed: unknown[]; changed: boolean }> {
    if (posts.length === 0) return { feed, changed: false }

    const lastItem = feed.at(-1)
    const lastIndexedAt =
      isRecord(lastItem) &&
      isRecord(lastItem.post) &&
      typeof lastItem.post.indexedAt === 'string'
        ? lastItem.post.indexedAt
        : new Date(0).toISOString()

    const existingUris = new Set<string>()
    for (const item of feed) {
      if (
        isRecord(item) &&
        isRecord(item.post) &&
        typeof item.post.uri === 'string'
      ) {
        existingUris.add(item.post.uri)
      }
    }

    const inFeed = posts.filter(
      (post) => post.indexedAt > lastIndexedAt && !existingUris.has(post.uri)
    )
    if (inFeed.length === 0) return { feed, changed: false }

    const newestToOldest = [...inFeed].reverse()
    await this.prefetchQuotedPosts(newestToOldest)
    const formatted = (
      await Promise.all(newestToOldest.map((post) => this.getPost(post)))
    ).filter((post): post is JsonRecord => post !== null)

    if (formatted.length === 0) return { feed, changed: false }

    const nextFeed = [...feed]
    for (const post of formatted) {
      const postIndexedAt = post.indexedAt as string
      const idx = nextFeed.findIndex(
        (item) =>
          isRecord(item) &&
          isRecord(item.post) &&
          typeof item.post.indexedAt === 'string' &&
          item.post.indexedAt < postIndexedAt
      )
      if (idx >= 0) {
        nextFeed.splice(idx, 0, { post })
      } else {
        nextFeed.push({ post })
      }
    }
    return { feed: nextFeed, changed: true }
  }
}

const updateFeedAuthorProfiles = (
  feed: unknown[],
  requester: string,
  localViewer: LocalViewer,
  profileRecord: JsonRecord
): { feed: unknown[]; changed: boolean } => {
  let changed = false
  const nextFeed = feed.map((item) => {
    if (
      isRecord(item) &&
      isRecord(item.post) &&
      isRecord(item.post.author) &&
      item.post.author.did === requester
    ) {
      changed = true
      return {
        ...item,
        post: {
          ...item.post,
          author: localViewer.updateProfileViewBasic(
            item.post.author,
            profileRecord
          )
        }
      }
    }
    return item
  })
  return { feed: changed ? nextFeed : feed, changed }
}

const isRequesterActor = async (
  actor: string | undefined,
  requester: string,
  localViewer: LocalViewer
): Promise<boolean> => {
  if (!actor) return false
  if (actor === requester) return true
  const handle = await localViewer.getRepoHandle()
  return Boolean(handle && actor.toLowerCase() === handle.toLowerCase())
}

const isThreadViewPost = (
  value: unknown
): value is JsonRecord & { post: JsonRecord & { uri: string } } =>
  isRecord(value) &&
  value.$type === 'app.bsky.feed.defs#threadViewPost' &&
  isRecord(value.post) &&
  typeof value.post.uri === 'string'

const getReplyRootUri = (record: unknown): string | undefined => {
  if (!isRecord(record) || !isRecord(record.reply)) return undefined
  if (!isRecord(record.reply.root)) return undefined
  return typeof record.reply.root.uri === 'string'
    ? record.reply.root.uri
    : undefined
}

const getReplyParentUri = (record: unknown): string | undefined => {
  if (!isRecord(record) || !isRecord(record.reply)) return undefined
  if (!isRecord(record.reply.parent)) return undefined
  return typeof record.reply.parent.uri === 'string'
    ? record.reply.parent.uri
    : undefined
}

// An embed's media: the embed itself, or a recordWithMedia's media (the AppView
// indexes a recordWithMedia as its record and its media).
const embedMedia = (embed: unknown): unknown =>
  isRecord(embed) && embed.$type === 'app.bsky.embed.recordWithMedia'
    ? embed.media
    : embed

const hasImageMedia = (embed: unknown): boolean => {
  if (!isRecord(embed) || typeof embed.$type !== 'string') return false
  if (embed.$type === 'app.bsky.embed.images') {
    return Array.isArray(embed.images) && embed.images.length > 0
  }
  if (embed.$type === 'app.bsky.embed.gallery') {
    return (
      Array.isArray(embed.items) &&
      embed.items.some(
        (item) =>
          isRecord(item) && item.$type === 'app.bsky.embed.gallery#image'
      )
    )
  }
  return false
}

const hasVideoMedia = (embed: unknown): boolean =>
  isRecord(embed) && embed.$type === 'app.bsky.embed.video'

// The AppView's getAuthorFeed filter, applied to the account's own local posts
// (never reposts) before they are formatted and inserted.
const filterAuthorFeedPosts = (
  posts: LocalRecordDescript[],
  feed: unknown[],
  filter: string | null,
  did: string
): LocalRecordDescript[] => {
  if (
    filter === null ||
    filter === 'posts_with_replies' ||
    filter === 'posts_and_replies_only'
  ) {
    return posts
  }
  if (filter === 'posts_no_replies') {
    return posts.filter((post) => !isRecord(post.record.reply))
  }
  if (filter === 'posts_with_media') {
    return posts.filter((post) => hasImageMedia(embedMedia(post.record.embed)))
  }
  if (filter === 'posts_with_video') {
    return posts.filter((post) => hasVideoMedia(embedMedia(post.record.embed)))
  }
  if (filter === 'posts_and_author_threads') {
    const parentByUri = new Map<string, string | null>()
    for (const item of feed) {
      // Reposts are not part of a self-thread; a pinned post (reasonPin) is.
      if (
        !isRecord(item) ||
        (isRecord(item.reason) &&
          item.reason.$type === 'app.bsky.feed.defs#reasonRepost')
      ) {
        continue
      }
      if (!isRecord(item.post) || typeof item.post.uri !== 'string') continue
      parentByUri.set(
        item.post.uri,
        getReplyParentUri(item.post.record) ?? null
      )
    }
    for (const post of posts) {
      parentByUri.set(post.uri, getReplyParentUri(post.record) ?? null)
    }
    // A chain longer than the map has posts is a reply cycle: not a thread.
    const inSelfThread = (uri: string): boolean => {
      let current = parentByUri.get(uri)
      for (let steps = 0; current; steps++) {
        if (steps >= parentByUri.size) return false
        if (!parentByUri.has(current)) return false
        current = parentByUri.get(current)
      }
      return true
    }
    return posts.filter((post) => {
      if (!isRecord(post.record.reply)) return true
      const rootUri = getReplyRootUri(post.record)
      if (!rootUri || !rootUri.startsWith(`at://${did}/`)) return false
      return inSelfThread(post.uri)
    })
  }
  return posts
}

const updateThreadAuthorProfiles = (
  view: JsonRecord,
  requester: string,
  localViewer: LocalViewer,
  profileRecord: JsonRecord
): { view: JsonRecord; changed: boolean } => {
  let changed = false
  let post = view.post as JsonRecord
  if (isRecord(post.author) && post.author.did === requester) {
    post = {
      ...post,
      author: localViewer.updateProfileViewBasic(post.author, profileRecord)
    }
    changed = true
  }

  let parent = view.parent
  if (isThreadViewPost(view.parent)) {
    const updatedParent = updateThreadAuthorProfiles(
      view.parent,
      requester,
      localViewer,
      profileRecord
    )
    if (updatedParent.changed) {
      parent = updatedParent.view
      changed = true
    }
  }

  let replies = view.replies
  if (Array.isArray(view.replies)) {
    let repliesChanged = false
    const nextReplies = view.replies.map((reply) => {
      if (!isThreadViewPost(reply)) return reply
      const updated = updateThreadAuthorProfiles(
        reply,
        requester,
        localViewer,
        profileRecord
      )
      if (updated.changed) repliesChanged = true
      return updated.view
    })
    if (repliesChanged) {
      replies = nextReplies
      changed = true
    }
  }

  if (!changed) return { view, changed: false }
  return {
    view: {
      ...view,
      post,
      ...(parent !== undefined ? { parent } : {}),
      ...(replies !== undefined ? { replies } : {})
    },
    changed: true
  }
}

const insertIntoThreadReplies = async (
  localViewer: LocalViewer,
  view: JsonRecord,
  descript: LocalRecordDescript
): Promise<{ view: JsonRecord; changed: boolean }> => {
  const post = view.post as JsonRecord
  if (getReplyParentUri(descript.record) === post.uri) {
    const existingReplies = Array.isArray(view.replies) ? view.replies : []
    const alreadyPresent = existingReplies.some(
      (reply) => isThreadViewPost(reply) && reply.post.uri === descript.uri
    )
    if (alreadyPresent) return { view, changed: false }

    const postView = await localViewer.getPost(descript)
    if (!postView) return { view, changed: false }
    const threadPost: JsonRecord = {
      $type: 'app.bsky.feed.defs#threadViewPost',
      post: postView
    }
    return {
      view: {
        ...view,
        replies: [threadPost, ...existingReplies]
      },
      changed: true
    }
  }

  if (!Array.isArray(view.replies)) return { view, changed: false }

  let changed = false
  const replies = await Promise.all(
    view.replies.map(async (reply) => {
      if (!isThreadViewPost(reply)) return reply
      const updated = await insertIntoThreadReplies(
        localViewer,
        reply,
        descript
      )
      if (updated.changed) changed = true
      return updated.view
    })
  )
  return changed
    ? { view: { ...view, replies }, changed: true }
    : { view, changed: false }
}

const addPostsToThread = async (
  localViewer: LocalViewer,
  original: JsonRecord,
  posts: LocalRecordDescript[]
): Promise<{ view: JsonRecord; changed: boolean }> => {
  const threadPost = original.post as JsonRecord
  const threadRootUri = getReplyRootUri(threadPost.record)
  const inThread = posts.filter((post) => {
    const rootUri = getReplyRootUri(post.record)
    if (!rootUri) return false
    return rootUri === threadPost.uri || rootUri === threadRootUri
  })
  if (inThread.length === 0) return { view: original, changed: false }

  await localViewer.prefetchQuotedPosts(inThread)
  let view = original
  let changed = false
  for (const record of inThread) {
    const updated = await insertIntoThreadReplies(localViewer, view, record)
    if (updated.changed) {
      view = updated.view
      changed = true
    }
  }
  return { view, changed }
}

const parseParentHeight = (raw: string | null): number => {
  if (raw === null || !/^\d+$/.test(raw)) return 80
  const value = Number(raw)
  return value >= 0 && value <= 1000 ? value : 80
}

// Walks the requested post's local parents upward (at most `parentHeight`),
// then asks the AppView for the highest ancestor that is not local, with the
// height left, and nests it above them. A failed lookup leaves no parent.
const buildLocalParentChain = async (
  localViewer: LocalViewer,
  localPosts: LocalRecordDescript[],
  requested: LocalRecordDescript,
  parentHeight: number
): Promise<JsonRecord | undefined> => {
  const byUri = new Map(localPosts.map((post) => [post.uri, post]))
  const seen = new Set<string>([requested.uri])
  // Nearest parent first.
  const ancestors: JsonRecord[] = []
  let parentUri = getReplyParentUri(requested.record)
  while (
    parentUri &&
    parentUri.length <= MAX_AT_URI_LENGTH &&
    ancestors.length < parentHeight &&
    !seen.has(parentUri)
  ) {
    seen.add(parentUri)
    const descript = byUri.get(parentUri)
    if (!descript) {
      const data = await localViewer.fetchAppViewJson(
        'app.bsky.feed.getPostThread',
        `?uri=${encodeURIComponent(parentUri)}&depth=0&parentHeight=${
          parentHeight - ancestors.length - 1
        }`
      )
      if (
        data &&
        isRecord(data.thread) &&
        typeof data.thread.$type === 'string'
      ) {
        ancestors.push(data.thread)
      }
      break
    }
    const postView = await localViewer.getPost(descript)
    if (!postView) break
    ancestors.push({
      $type: 'app.bsky.feed.defs#threadViewPost',
      post: postView
    })
    parentUri = getReplyParentUri(descript.record)
  }
  let chain: JsonRecord | undefined
  for (const ancestor of ancestors.reverse()) {
    chain = chain ? { ...ancestor, parent: chain } : ancestor
  }
  return chain
}

// Answers a getPostThread NotFound from the account's own not-yet-indexed
// posts, as Bluesky's PDS does.
const buildNotFoundThread = async ({
  localViewer,
  local,
  search,
  requester
}: {
  localViewer: LocalViewer
  local: LocalRecords
  search: string
  requester: string
}): Promise<JsonRecord | null> => {
  const params = new URLSearchParams(search)
  const requestedUri = params.get('uri')
  if (!requestedUri) return null

  let parsed: AtUri
  try {
    parsed = new AtUri(requestedUri)
  } catch {
    return null
  }
  if (!(await isRequesterActor(parsed.hostname, requester, localViewer))) {
    return null
  }

  // Exactly a post's at-uri, with nothing after its record key, so another
  // uri the AppView did not find never answers as the account's post.
  if (
    parsed.collection !== POST_COLLECTION ||
    requestedUri !== `at://${parsed.hostname}/${POST_COLLECTION}/${parsed.rkey}`
  ) {
    return null
  }
  const normalizedUri = AtUri.make(
    requester,
    POST_COLLECTION,
    parsed.rkey
  ).toString()
  const found = local.posts.find((post) => post.uri === normalizedUri)
  if (!found) return null
  // One getPosts call for every quote in the thread.
  await localViewer.prefetchQuotedPosts(local.posts)
  const postView = await localViewer.getPost(found)
  if (!postView) return null

  let thread: JsonRecord = {
    $type: 'app.bsky.feed.defs#threadViewPost',
    post: postView
  }
  const rest = local.posts.filter((post) => post.uri !== found.uri)
  const inserted = await addPostsToThread(localViewer, thread, rest)
  thread = inserted.view

  const parent = await buildLocalParentChain(
    localViewer,
    local.posts,
    found,
    parseParentHeight(params.get('parentHeight'))
  )
  if (parent) thread = { ...thread, parent }
  // The AppView's ancestors can show the account's own older posts.
  if (local.profile) {
    thread = updateThreadAuthorProfiles(
      thread,
      requester,
      localViewer,
      local.profile.record
    ).view
  }
  return thread
}

const mungeResponse = async ({
  nsid,
  search,
  original,
  local,
  localViewer,
  requester
}: {
  nsid: string
  search: string
  original: JsonRecord
  local: LocalRecords
  localViewer: LocalViewer
  requester: string
}): Promise<JsonRecord | null> => {
  switch (nsid) {
    case 'app.bsky.actor.getProfile': {
      if (!local.profile || original.did !== requester) return null
      return localViewer.updateProfileDetailed(original, local.profile.record)
    }

    case 'app.bsky.actor.getProfiles': {
      if (!local.profile || !Array.isArray(original.profiles)) return null
      let changed = false
      const profiles = original.profiles.map((prof) => {
        if (!isRecord(prof) || prof.did !== requester) return prof
        changed = true
        return localViewer.updateProfileDetailed(prof, local.profile!.record)
      })
      return changed ? { ...original, profiles } : null
    }

    case 'app.bsky.feed.getTimeline': {
      if (!Array.isArray(original.feed)) return null
      const hasCursor = Boolean(new URLSearchParams(search).get('cursor'))
      let feed = original.feed
      let changed = false
      if (local.profile) {
        const updated = updateFeedAuthorProfiles(
          feed,
          requester,
          localViewer,
          local.profile.record
        )
        feed = updated.feed
        changed = updated.changed
      }
      if (!hasCursor) {
        const inserted = await localViewer.formatAndInsertPostsInFeed(
          feed,
          local.posts
        )
        if (inserted.changed) {
          feed = inserted.feed
          changed = true
        }
      }
      return changed ? { ...original, feed } : null
    }

    case 'app.bsky.feed.getAuthorFeed': {
      if (!Array.isArray(original.feed)) return null
      const params = new URLSearchParams(search)
      const actor = params.get('actor')?.trim()
      if (!(await isRequesterActor(actor, requester, localViewer))) return null
      const hasCursor = Boolean(params.get('cursor'))

      let feed = original.feed
      let changed = false
      if (local.profile) {
        const updated = updateFeedAuthorProfiles(
          feed,
          requester,
          localViewer,
          local.profile.record
        )
        feed = updated.feed
        changed = updated.changed
      }
      if (!hasCursor) {
        const filtered = filterAuthorFeedPosts(
          local.posts,
          feed,
          params.get('filter'),
          requester
        )
        const inserted = await localViewer.formatAndInsertPostsInFeed(
          feed,
          filtered
        )
        if (inserted.changed) {
          feed = inserted.feed
          changed = true
        }
      }
      return changed ? { ...original, feed } : null
    }

    case 'app.bsky.feed.getActorLikes': {
      if (!local.profile || !Array.isArray(original.feed)) return null
      const updated = updateFeedAuthorProfiles(
        original.feed,
        requester,
        localViewer,
        local.profile.record
      )
      return updated.changed ? { ...original, feed: updated.feed } : null
    }

    case 'app.bsky.feed.getPostThread': {
      if (!isThreadViewPost(original.thread)) return null
      let thread: JsonRecord = original.thread
      let changed = false
      if (local.profile) {
        const updated = updateThreadAuthorProfiles(
          thread,
          requester,
          localViewer,
          local.profile.record
        )
        thread = updated.view
        changed = updated.changed
      }
      if (local.posts.length > 0) {
        const inserted = await addPostsToThread(
          localViewer,
          thread,
          local.posts
        )
        if (inserted.changed) {
          thread = inserted.view
          changed = true
        }
      }
      return changed ? { ...original, thread } : null
    }

    default:
      return null
  }
}

/**
 * Patches a JSON response from the configured AppView for the six
 * read-after-write NSIDs with the account's own profile and post records
 * written after `rev`. A status-200 answer is patched in place; a status-400
 * `getPostThread` NotFound is answered locally as a 200. Returns `null`
 * whenever the answer should pass through unchanged (unsupported NSID, another
 * status, nothing written after `rev`, another user's view, or any
 * parse/patching error).
 */
export const patchReadAfterWriteResponse = async ({
  database,
  did,
  nsid,
  search,
  pdsHostname,
  rev,
  body,
  appView,
  keypair,
  status = 200,
  now = Date.now()
}: PatchReadAfterWriteInput): Promise<PatchReadAfterWriteResult | null> => {
  if (!isReadAfterWriteNsid(nsid) || !rev) return null
  if (
    status !== 200 &&
    !(status === 400 && nsid === 'app.bsky.feed.getPostThread')
  ) {
    return null
  }

  try {
    const local = await loadLocalRecordsSinceRev(database, did, rev)
    if (!local.profile && local.posts.length === 0) return null

    let parsed: unknown
    try {
      parsed = JSON.parse(body)
    } catch (error) {
      logger.warn({
        message: 'Failed to parse AppView response for read-after-write patch',
        did,
        nsid,
        errorName: error instanceof Error ? error.name : 'UnknownError'
      })
      return null
    }
    if (!isRecord(parsed)) return null

    const localViewer = new LocalViewer(
      database,
      did,
      pdsHostname,
      appView,
      keypair,
      local.profile?.record ?? null,
      local.posts
    )

    if (status === 400) {
      if (parsed.error !== 'NotFound') return null
      const thread = await buildNotFoundThread({
        localViewer,
        local,
        search,
        requester: did
      })
      if (!thread) return null
      return {
        body: JSON.stringify({ thread }),
        lag: getLocalLag(local, now),
        status: 200
      }
    }

    const patched = await mungeResponse({
      nsid,
      search,
      original: parsed,
      local,
      localViewer,
      requester: did
    })
    if (!patched) return null

    return {
      body: JSON.stringify(patched),
      lag: getLocalLag(local, now)
    }
  } catch (error) {
    logger.warn({
      message: 'Failed to apply read-after-write patch to AppView response',
      did,
      nsid,
      err: toLoggableError(error)
    })
    return null
  }
}
