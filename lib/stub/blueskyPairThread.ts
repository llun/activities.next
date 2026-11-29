import type { Database } from '@/lib/database/types'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

const MINUTE = 60_000
const didOf = (name: string) =>
  `did:plc:${name
    .toLowerCase()
    .replace(/[^a-z]/g, '')
    .padEnd(24, 'x')
    .slice(0, 24)}`

/**
 * A fediverse post P by `ownerId`, cross-posted to `ownerDid` as Q (a grouped
 * pair while `ownerId`'s linked or hosted account holds `ownerDid`), with
 * replies on both networks, `start` + n minutes:
 *
 * - 0: P and Q
 * - 0.5: an unrepaired Bluesky reply stored under P (the shape before 4b)
 * - 1, 3: Bluesky replies to Q
 * - 2: a fediverse reply to P by `replierId`
 * - 4: P's author's fediverse self-reply P2 and its copy Q2, a reply to Q
 * - 5: a Bluesky reply to Q2
 */
export const storeBlueskyPairThread = async (
  database: Database,
  {
    ownerId,
    ownerDid,
    replierId,
    key,
    start
  }: {
    ownerId: string
    ownerDid: string
    replierId: string
    key: string
    start: number
  }
) => {
  const at = (minutes: number) => start + minutes * MINUTE
  const ownerBlueskyId = (await database.upsertBlueskyActor({
    did: ownerDid,
    handle: `${key}-owner.bsky.social`
  })) as string
  const samDid = didOf(`${key}sam`)
  const samId = (await database.upsertBlueskyActor({
    did: samDid,
    handle: `${key}-sam.bsky.social`,
    name: 'Sam Rivera'
  })) as string

  const blueskyPost = async (
    did: string,
    actorId: string,
    rkey: string,
    minutes: number,
    text: string,
    replyToStatusId?: string
  ) =>
    (await database.upsertBlueskyPost({
      uri: `at://${did}/app.bsky.feed.post/${rkey}`,
      cid: `cid-${rkey}`,
      did,
      rkey,
      actorId,
      text: `<p>${text}</p>`,
      createdAt: at(minutes),
      replyToStatusId,
      attachments: []
    }))!.statusId

  const note = async (
    actorId: string,
    name: string,
    minutes: number,
    text: string,
    reply?: string
  ) => {
    const id = `${actorId}/statuses/${key}-${name}`
    await database.createNote({
      id,
      url: id,
      actorId,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      text: `<p>${text}</p>`,
      createdAt: at(minutes),
      ...(reply ? { reply } : null)
    })
    return id
  }

  const crosspost = async (statusId: string, rkey: string) => {
    await database.claimBlueskyCrosspost({
      statusId,
      actorId: ownerId,
      did: ownerDid
    })
    const attemptId = await database.beginBlueskyCrosspostAttempt({ statusId })
    await database.markBlueskyCrosspostPosted({
      statusId,
      attemptId: attemptId!,
      uri: `at://${ownerDid}/app.bsky.feed.post/${rkey}`,
      cid: `cid-${rkey}`
    })
  }

  const postId = await note(ownerId, 'post', 0, 'Trail run at dawn')
  await crosspost(postId, `${key}q`)
  const copyId = await blueskyPost(
    ownerDid,
    ownerBlueskyId,
    `${key}q`,
    0,
    'Trail run at dawn'
  )
  const unrepairedReplyId = await blueskyPost(
    samDid,
    samId,
    `${key}r0`,
    0.5,
    'Stored the old way, under the fediverse post',
    postId
  )
  const firstBlueskyReplyId = await blueskyPost(
    samDid,
    samId,
    `${key}r1`,
    1,
    'Lovely light on the ridge',
    copyId
  )
  const fediverseReplyId = await note(
    replierId,
    'reply',
    2,
    'Which trail was this?',
    postId
  )
  const secondBlueskyReplyId = await blueskyPost(
    samDid,
    samId,
    `${key}r3`,
    3,
    'Saving this route',
    copyId
  )
  const selfReplyId = await note(
    ownerId,
    'self',
    4,
    'The north loop, about 12 km',
    postId
  )
  await crosspost(selfReplyId, `${key}q2`)
  const selfReplyCopyId = await blueskyPost(
    ownerDid,
    ownerBlueskyId,
    `${key}q2`,
    4,
    'The north loop, about 12 km',
    copyId
  )
  const replyToSelfCopyId = await blueskyPost(
    samDid,
    samId,
    `${key}r4`,
    5,
    'Thanks, adding it to my list',
    selfReplyCopyId
  )
  return {
    postId,
    copyId,
    unrepairedReplyId,
    firstBlueskyReplyId,
    fediverseReplyId,
    secondBlueskyReplyId,
    selfReplyId,
    selfReplyCopyId,
    replyToSelfCopyId,
    samId
  }
}
