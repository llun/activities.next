import {
  blueskyEditNotShownGroupKey,
  blueskyEditNotShownUriOf
} from '@/lib/services/bluesky/editNotShownGroupKey'

const URI = 'at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/3kreply'

describe('blueskyEditNotShownGroupKey', () => {
  it('names the copy the notification is about', () => {
    expect(blueskyEditNotShownGroupKey(URI)).toBe(
      `bluesky_edit_not_shown:${URI}`
    )
  })

  it('reads the copy back out of a group key', () => {
    expect(blueskyEditNotShownUriOf(blueskyEditNotShownGroupKey(URI))).toBe(URI)
  })

  it.each([
    ['no group key', undefined],
    ['a null group key', null],
    ['another type', `bluesky_reply_failed:${URI}`],
    ['a bare prefix', 'bluesky_edit_not_shown:']
  ])('reads nothing for %s', (_label, groupKey) => {
    expect(blueskyEditNotShownUriOf(groupKey)).not.toBeTruthy()
  })
})
