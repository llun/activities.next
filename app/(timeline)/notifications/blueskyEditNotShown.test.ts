import { resolveBlueskyEditNotShown } from '@/app/(timeline)/notifications/blueskyEditNotShown'
import type { BlueskyPostEdit } from '@/lib/database/domains/bluesky/types'
import type { Database } from '@/lib/database/types'
import { blueskyEditNotShownGroupKey } from '@/lib/services/bluesky/editNotShownGroupKey'

const AUTHOR_ID = 'https://test.llun.dev/users/llun'
const URI = 'at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/3kreply'
const WEB_URL = `https://bsky.app/profile/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/post/3kreply`

const edit = (overrides: Partial<BlueskyPostEdit> = {}): BlueskyPostEdit => ({
  uri: URI,
  statusId: 'https://test.llun.dev/users/llun/statuses/1',
  actorId: AUTHOR_ID,
  did: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa',
  baseCid: 'bafybase',
  newCid: 'bafynew',
  recordHash: null,
  snapshot: null,
  state: 'not_shown',
  error: 'Bluesky kept the earlier version of this post.',
  createdAt: 1,
  updatedAt: 2,
  ...overrides
})

describe('resolveBlueskyEditNotShown', () => {
  const getBlueskyPostEdit = vi.fn()
  const database = { getBlueskyPostEdit } as unknown as Database
  const notification = {
    type: 'bluesky_edit_not_shown' as const,
    groupKey: blueskyEditNotShownGroupKey(URI)
  }

  beforeEach(() => {
    getBlueskyPostEdit.mockReset().mockResolvedValue(edit())
  })

  it("returns the reason and the copy's web url to its author", async () => {
    expect(
      await resolveBlueskyEditNotShown(database, notification, AUTHOR_ID)
    ).toEqual({
      reason: 'Bluesky kept the earlier version of this post.',
      url: WEB_URL
    })
    expect(getBlueskyPostEdit).toHaveBeenCalledWith({ uri: URI })
  })

  it('returns a null reason when the edit has no error', async () => {
    getBlueskyPostEdit.mockResolvedValue(edit({ error: null }))

    expect(
      await resolveBlueskyEditNotShown(database, notification, AUTHOR_ID)
    ).toEqual({ reason: null, url: WEB_URL })
  })

  it('returns nothing to anyone but the author', async () => {
    expect(
      await resolveBlueskyEditNotShown(
        database,
        notification,
        'https://test.llun.dev/users/someone-else'
      )
    ).toBeUndefined()
  })

  it.each(['pending', 'sent', 'shown'] as const)(
    'returns nothing for a %s edit',
    async (state) => {
      getBlueskyPostEdit.mockResolvedValue(edit({ state }))

      expect(
        await resolveBlueskyEditNotShown(database, notification, AUTHOR_ID)
      ).toBeUndefined()
    }
  )

  it('returns nothing once the edit row is gone', async () => {
    getBlueskyPostEdit.mockResolvedValue(null)

    expect(
      await resolveBlueskyEditNotShown(database, notification, AUTHOR_ID)
    ).toBeUndefined()
  })

  it('reads nothing for another notification type', async () => {
    expect(
      await resolveBlueskyEditNotShown(
        database,
        { type: 'reply', groupKey: notification.groupKey },
        AUTHOR_ID
      )
    ).toBeUndefined()
    expect(getBlueskyPostEdit).not.toHaveBeenCalled()
  })

  it.each([
    ['no group key', undefined],
    ['an empty group key', ''],
    ['another group key', `bluesky_reply_failed:${URI}`]
  ])('reads nothing for %s', async (_label, groupKey) => {
    expect(
      await resolveBlueskyEditNotShown(
        database,
        { type: 'bluesky_edit_not_shown', groupKey },
        AUTHOR_ID
      )
    ).toBeUndefined()
    expect(getBlueskyPostEdit).not.toHaveBeenCalled()
  })
})
