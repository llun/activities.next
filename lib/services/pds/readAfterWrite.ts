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

const READ_AFTER_WRITE_NSIDS = new Set([
  'app.bsky.actor.getProfile',
  'app.bsky.actor.getProfiles',
  'app.bsky.feed.getTimeline',
  'app.bsky.feed.getAuthorFeed',
  'app.bsky.feed.getActorLikes',
  'app.bsky.feed.getPostThread'
])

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
  now?: number
}

export type PatchReadAfterWriteResult = {
  body: string
  lag: number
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

  constructor(
    private readonly database: Database,
    readonly did: string,
    private readonly pdsHostname: string,
    private readonly appView: { origin: string; did: string },
    private readonly keypair: Pick<Keypair, 'sign'>,
    private readonly localProfile: JsonRecord | null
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
      ...(avatarCid ? { avatar: this.getImageUrl(avatarCid) } : {})
    }
  }

  updateProfileViewBasic(view: JsonRecord, record: JsonRecord): JsonRecord {
    const avatarCid = extractBlobCid(record.avatar)
    return {
      ...view,
      displayName:
        typeof record.displayName === 'string' ? record.displayName : undefined,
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
    return {
      ...this.updateProfileView(view, record),
      banner: bannerCid ? this.getImageUrl(bannerCid) : undefined
    }
  }

  async getPost(descript: LocalRecordDescript): Promise<JsonRecord | null> {
    const author = await this.getProfileBasic()
    if (!author) return null
    const embed = descript.record.embed
      ? await this.formatPostEmbed(descript.record.embed)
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

  async formatPostEmbed(embed: unknown): Promise<JsonRecord | undefined> {
    if (!isRecord(embed) || typeof embed.$type !== 'string') return undefined
    switch (embed.$type) {
      case 'app.bsky.embed.images':
        return this.formatImageEmbed(embed)
      case 'app.bsky.embed.external':
        return this.formatExternalEmbed(embed)
      case 'app.bsky.embed.record':
        return this.formatRecordEmbed(embed)
      case 'app.bsky.embed.recordWithMedia':
        return this.formatRecordWithMediaEmbed(embed)
      default:
        // Video, gallery and unknown embeds are left out of patched posts.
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
    embed: JsonRecord
  ): Promise<JsonRecord | undefined> {
    if (!isRecord(embed.record) || typeof embed.record.uri !== 'string') {
      return undefined
    }
    const uri = embed.record.uri
    const view = await this.fetchRecordEmbedView(uri)
    return {
      $type: 'app.bsky.embed.record#view',
      record: view ?? {
        $type: 'app.bsky.embed.record#viewNotFound',
        uri,
        notFound: true
      }
    }
  }

  private async fetchAppViewJson(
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

  async prefetchQuotedPosts(posts: LocalRecordDescript[]): Promise<void> {
    this.quotedPostsPrefetched = true
    const uris: string[] = []
    const seen = new Set<string>()
    for (const post of posts) {
      const uri = extractQuotedPostUri(post.record)
      if (!uri || seen.has(uri) || this.quotedPostViews.has(uri)) continue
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

  private async fetchRecordEmbedView(uri: string): Promise<JsonRecord | null> {
    let collection: string
    try {
      collection = new AtUri(uri).collection
    } catch {
      return null
    }

    if (collection === POST_COLLECTION) {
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

    return null
  }

  private async formatRecordWithMediaEmbed(
    embed: JsonRecord
  ): Promise<JsonRecord | undefined> {
    if (!isRecord(embed.media) || !isRecord(embed.record)) return undefined
    const media =
      embed.media.$type === 'app.bsky.embed.images'
        ? this.formatImageEmbed(embed.media)
        : embed.media.$type === 'app.bsky.embed.external'
          ? this.formatExternalEmbed(embed.media)
          : undefined
    if (!media) return undefined

    const record = await this.formatRecordEmbed(embed.record)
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
 * Patches a status-200 JSON response from the configured AppView for the six
 * read-after-write NSIDs with the account's own profile and post records
 * written after `rev`. Returns `null` whenever the answer should pass through
 * unchanged (unsupported NSID, nothing written after `rev`, another user's
 * view, or any parse/patching error).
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
  now = Date.now()
}: PatchReadAfterWriteInput): Promise<PatchReadAfterWriteResult | null> => {
  if (!isReadAfterWriteNsid(nsid) || !rev) return null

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
      local.profile?.record ?? null
    )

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
