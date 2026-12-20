import { resolveFailedBlueskyReply } from '@/app/(timeline)/notifications/failedBlueskyReply'
import type { BlueskyReplyWrite } from '@/lib/database/domains/bluesky/types'
import type { Database } from '@/lib/database/types'
import { blueskyReplyFailedGroupKey } from '@/lib/services/bluesky/replyFailedGroupKey'

const AUTHOR_ID = 'https://test.llun.dev/users/replier'
const REPLY_ID =
  'https://bsky.app/profile/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/post/3kreply'

const failedWrite = (
  overrides: Partial<BlueskyReplyWrite> = {}
): BlueskyReplyWrite => ({
  statusId: REPLY_ID,
  actorId: AUTHOR_ID,
  did: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa',
  uri: 'at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/3kreply',
  parentStatusId:
    'https://bsky.app/profile/did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/post/3kparent',
  record: '{}',
  text: 'My reply text',
  state: 'failed',
  cid: null,
  error: 'Bluesky did not accept the reply.',
  createdAt: 1,
  updatedAt: 2,
  ...overrides
})

describe('resolveFailedBlueskyReply', () => {
  const getBlueskyReplyWrite = vi.fn()
  const database = { getBlueskyReplyWrite } as unknown as Database
  const notification = {
    type: 'bluesky_reply_failed' as const,
    groupKey: blueskyReplyFailedGroupKey(REPLY_ID)
  }

  beforeEach(() => {
    getBlueskyReplyWrite.mockReset().mockResolvedValue(failedWrite())
  })

  it("returns the failed reply's text and reason to its author", async () => {
    expect(
      await resolveFailedBlueskyReply(database, notification, AUTHOR_ID)
    ).toEqual({
      text: 'My reply text',
      reason: 'Bluesky did not accept the reply.',
      kind: 'reply'
    })
    expect(getBlueskyReplyWrite).toHaveBeenCalledWith({ statusId: REPLY_ID })
  })

  it('calls a write that replies to nothing and embeds a post a quote', async () => {
    getBlueskyReplyWrite.mockResolvedValue(
      failedWrite({
        record: JSON.stringify({
          text: 'Look',
          embed: { $type: 'app.bsky.embed.record' }
        })
      })
    )

    expect(
      await resolveFailedBlueskyReply(database, notification, AUTHOR_ID)
    ).toMatchObject({ kind: 'quote' })
  })

  it('returns a null reason when the write has no error', async () => {
    getBlueskyReplyWrite.mockResolvedValue(failedWrite({ error: null }))

    expect(
      await resolveFailedBlueskyReply(database, notification, AUTHOR_ID)
    ).toEqual({ text: 'My reply text', reason: null, kind: 'reply' })
  })

  it('returns nothing to anyone but the author', async () => {
    expect(
      await resolveFailedBlueskyReply(
        database,
        notification,
        'https://test.llun.dev/users/someone-else'
      )
    ).toBeUndefined()
  })

  it.each(['pending', 'posting', 'posted'] as const)(
    'returns nothing for a %s write',
    async (state) => {
      getBlueskyReplyWrite.mockResolvedValue(failedWrite({ state }))

      expect(
        await resolveFailedBlueskyReply(database, notification, AUTHOR_ID)
      ).toBeUndefined()
    }
  )

  it('returns nothing once the write is gone', async () => {
    getBlueskyReplyWrite.mockResolvedValue(null)

    expect(
      await resolveFailedBlueskyReply(database, notification, AUTHOR_ID)
    ).toBeUndefined()
  })

  it('reads nothing for another notification type', async () => {
    expect(
      await resolveFailedBlueskyReply(
        database,
        { type: 'reply', groupKey: notification.groupKey },
        AUTHOR_ID
      )
    ).toBeUndefined()
    expect(getBlueskyReplyWrite).not.toHaveBeenCalled()
  })

  it.each([
    ['no group key', undefined],
    ['an empty group key', ''],
    ['another group key', `reply:${REPLY_ID}`]
  ])('reads nothing for %s', async (_label, groupKey) => {
    expect(
      await resolveFailedBlueskyReply(
        database,
        { type: 'bluesky_reply_failed', groupKey },
        AUTHOR_ID
      )
    ).toBeUndefined()
    expect(getBlueskyReplyWrite).not.toHaveBeenCalled()
  })
})
