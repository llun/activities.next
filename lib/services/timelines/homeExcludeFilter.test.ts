import { Database } from '@/lib/database/types'
import { Status, StatusType } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import {
  applyHomeExcludes,
  getReadingExcludes,
  hasHomeExcludes
} from './homeExcludeFilter'

const author = 'https://llun.test/users/author'
const other = 'https://remote.test/users/other'

const note = (name: string, overrides: Partial<Status> = {}): Status =>
  ({
    id: `${author}/statuses/${name}`,
    actorId: author,
    type: StatusType.enum.Note,
    to: [ACTIVITY_STREAM_PUBLIC],
    cc: [],
    reply: '',
    ...overrides
  }) as Status

const NONE = { direct: false, reblogs: false, quotes: false, replies: false }

const parents = new Map<string, string>([
  [`${author}/statuses/own-parent`, author],
  [`${other}/statuses/their-parent`, other]
])

// Stands in for the batched same-author parent query: `all` is defined
// below, so it is looked up when the mock runs.
const database = {
  getSelfReplyStatusIds: vi.fn(async ({ statusIds }: { statusIds: string[] }) =>
    statusIds.filter((id) => {
      const status = all.find((item) => item.id === id)
      return (
        status !== undefined &&
        parents.get((status as { reply?: string }).reply ?? '') ===
          status.actorId
      )
    })
  )
} as unknown as Database & {
  getSelfReplyStatusIds: ReturnType<typeof vi.fn>
}

const plain = note('plain')
const boost = note('boost', { type: StatusType.enum.Announce } as never)
const direct = note('direct', { to: [other], cc: [] })
const quote = note('quote', {
  quote: { quotedStatusId: `${other}/statuses/q`, state: 'accepted' }
} as never)
const selfReply = note('self-reply', { reply: `${author}/statuses/own-parent` })
const reply = note('reply', { reply: `${other}/statuses/their-parent` })
const orphanReply = note('orphan-reply', {
  reply: `${other}/statuses/unknown`
})
const all = [plain, boost, direct, quote, selfReply, reply, orphanReply]

const ids = (statuses: Status[]) =>
  statuses.map((status) => status.id.split('/').pop())

describe('applyHomeExcludes', () => {
  it('keeps everything when no filter is on', async () => {
    expect(hasHomeExcludes(NONE)).toBe(false)
    expect(await applyHomeExcludes(database, NONE, all)).toEqual(all)
  })

  it('drops boosts for exclude_reblogs', async () => {
    expect(
      ids(await applyHomeExcludes(database, { ...NONE, reblogs: true }, all))
    ).not.toContain('boost')
  })

  it('drops direct messages for exclude_direct, never a boost', async () => {
    const kept = ids(
      await applyHomeExcludes(database, { ...NONE, direct: true }, all)
    )
    expect(kept).not.toContain('direct')
    expect(kept).toContain('boost')
    expect(kept).toContain('plain')
  })

  it('drops quote posts for exclude_quotes', async () => {
    expect(
      ids(await applyHomeExcludes(database, { ...NONE, quotes: true }, all))
    ).toEqual([
      'plain',
      'boost',
      'direct',
      'self-reply',
      'reply',
      'orphan-reply'
    ])
  })

  it('drops replies to others for exclude_replies but keeps a thread', async () => {
    expect(
      ids(await applyHomeExcludes(database, { ...NONE, replies: true }, all))
    ).toEqual(['plain', 'boost', 'direct', 'quote', 'self-reply'])
  })
})

describe('applyHomeExcludes own posts and boosts', () => {
  const otherPost = note('other-post', { actorId: other })
  const otherBoost = note('other-boost', {
    actorId: other,
    type: StatusType.enum.Announce
  } as never)

  it('drops the viewer own boosts but keeps their posts and others boosts', async () => {
    expect(
      ids(
        await applyHomeExcludes(database, { ...NONE, ownBoostsOf: author }, [
          plain,
          boost,
          otherPost,
          otherBoost
        ])
      )
    ).toEqual(['plain', 'other-post', 'other-boost'])
  })

  it('drops the viewer own posts but keeps their boosts', async () => {
    const options = { ...NONE, ownPostsOf: author }
    expect(hasHomeExcludes(options)).toBe(true)
    expect(
      ids(await applyHomeExcludes(database, options, [plain, boost, otherPost]))
    ).toEqual(['boost', 'other-post'])
  })

  it('checks every reply of a batch in one query, and none without exclude_replies', async () => {
    database.getSelfReplyStatusIds.mockClear()

    await applyHomeExcludes(database, NONE, all)
    expect(database.getSelfReplyStatusIds).not.toHaveBeenCalled()

    await applyHomeExcludes(database, { ...NONE, replies: true }, all)
    expect(database.getSelfReplyStatusIds).toHaveBeenCalledTimes(1)
    expect(database.getSelfReplyStatusIds).toHaveBeenCalledWith({
      statusIds: [selfReply.id, reply.id, orphanReply.id]
    })
  })
})

describe('getReadingExcludes', () => {
  const id = 'https://llun.test/users/viewer'

  it("uses Mastodon's web defaults when nothing is stored", () => {
    expect(getReadingExcludes({ id })).toEqual({
      ownPostsOf: undefined,
      ownBoostsOf: id
    })
  })

  it('follows the stored switches', () => {
    expect(
      getReadingExcludes({
        id,
        readingShowOwnPosts: false,
        readingShowOwnBoosts: true
      })
    ).toEqual({ ownPostsOf: id, ownBoostsOf: undefined })
  })
})
