import { applyMute } from '@/lib/actions/applyMute'
import { applyUnmute } from '@/lib/actions/applyUnmute'
import type { Database } from '@/lib/database/types'
import { enqueueBlueskyRelationSync } from '@/lib/services/bluesky/moderation'

vi.mock('@/lib/services/bluesky/moderation', () => ({
  enqueueBlueskyRelationSync: vi.fn()
}))

const actorId = 'https://social.example/users/kade'
const targetActorId =
  'https://bsky.app/profile/did:plc:abcdefghijklmnopqrstuvwx'

describe('applyMute and applyUnmute', () => {
  const database = {
    getMute: vi.fn(),
    createMute: vi.fn(),
    deleteMute: vi.fn()
  }
  const db = database as unknown as Database
  const mute = (endsAt: number | null) =>
    applyMute({
      database: db,
      actorId,
      targetActorId,
      notifications: true,
      endsAt
    })

  beforeEach(() => {
    vi.resetAllMocks()
    database.createMute.mockImplementation(async (input) => input)
  })

  it('sends a mute without an end to Bluesky', async () => {
    database.getMute.mockResolvedValue(null)
    await mute(null)
    expect(enqueueBlueskyRelationSync).toHaveBeenCalledWith(
      db,
      actorId,
      targetActorId,
      'mute'
    )
  })

  it('sends nothing again for a mute without an end that already was one', async () => {
    database.getMute.mockResolvedValue({ endsAt: null })
    await mute(null)
    expect(enqueueBlueskyRelationSync).not.toHaveBeenCalled()
  })

  it('keeps a new timed mute here', async () => {
    database.getMute.mockResolvedValue(null)
    await mute(Date.now() + 60_000)
    expect(enqueueBlueskyRelationSync).not.toHaveBeenCalled()
  })

  it('lifts the Bluesky mute when a mute without an end gets one', async () => {
    database.getMute.mockResolvedValue({ endsAt: null })
    await mute(Date.now() + 60_000)
    expect(enqueueBlueskyRelationSync).toHaveBeenCalledTimes(1)
  })

  it('unmutes on Bluesky only a mute without an end', async () => {
    database.deleteMute.mockResolvedValueOnce({ endsAt: Date.now() + 60_000 })
    expect(await applyUnmute({ database: db, actorId, targetActorId })).toEqual(
      { endsAt: expect.any(Number) }
    )
    database.deleteMute.mockResolvedValueOnce(null)
    await applyUnmute({ database: db, actorId, targetActorId })
    expect(enqueueBlueskyRelationSync).not.toHaveBeenCalled()

    database.deleteMute.mockResolvedValueOnce({ endsAt: null })
    await applyUnmute({ database: db, actorId, targetActorId })
    expect(enqueueBlueskyRelationSync).toHaveBeenCalledWith(
      db,
      actorId,
      targetActorId,
      'mute'
    )
  })
})
