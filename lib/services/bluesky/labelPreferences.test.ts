import { getBlueskyAgent } from '@/lib/services/bluesky/agent'
import { getBlueskyLabelPrefsForViewer } from '@/lib/services/bluesky/labelPreferences'
import { isBlueskyAllowed } from '@/lib/services/bluesky/policy'
import {
  consumeBlueskyViewerModerationRead,
  readBlueskyLabelPrefs
} from '@/lib/services/bluesky/viewerModeration'
import type { Actor } from '@/lib/types/domain/actor'
import { DEFAULT_BLUESKY_LABEL_PREFS } from '@/lib/utils/blueskyLabels'
import { logger } from '@/lib/utils/logger'

vi.mock('@/lib/services/bluesky/agent', () => ({ getBlueskyAgent: vi.fn() }))
vi.mock('@/lib/services/bluesky/policy', () => ({ isBlueskyAllowed: vi.fn() }))
vi.mock('@/lib/services/bluesky/viewerModeration', () => ({
  consumeBlueskyViewerModerationRead: vi.fn(),
  readBlueskyLabelPrefs: vi.fn()
}))

const database = {} as never
const actor = { id: 'https://llun.test/users/me' } as Actor
const agent = { did: 'did:plc:viewer' }
const prefs = {
  adultContentEnabled: true,
  global: { nudity: 'hide' as const },
  moderation: {}
}

describe('getBlueskyLabelPrefsForViewer', () => {
  beforeEach(() => {
    vi.mocked(isBlueskyAllowed).mockResolvedValue(true)
    vi.mocked(getBlueskyAgent).mockResolvedValue(agent as never)
    vi.mocked(consumeBlueskyViewerModerationRead).mockResolvedValue(true)
    vi.mocked(readBlueskyLabelPrefs).mockResolvedValue(prefs)
  })

  it('reads the linked account’s preferences, spending one read', async () => {
    await expect(
      getBlueskyLabelPrefsForViewer(database, actor)
    ).resolves.toEqual({ prefs, fallback: false })
    expect(consumeBlueskyViewerModerationRead).toHaveBeenCalledWith(
      database,
      actor.id,
      'label-preferences'
    )
  })

  it('answers the defaults without a read when Bluesky is not allowed', async () => {
    vi.mocked(isBlueskyAllowed).mockResolvedValue(false)
    await expect(
      getBlueskyLabelPrefsForViewer(database, actor)
    ).resolves.toEqual({ prefs: DEFAULT_BLUESKY_LABEL_PREFS, fallback: true })
    expect(getBlueskyAgent).not.toHaveBeenCalled()
  })

  it('answers a fallback with no usable Bluesky session, without spending a read', async () => {
    vi.mocked(getBlueskyAgent).mockResolvedValue(null)
    await expect(
      getBlueskyLabelPrefsForViewer(database, actor)
    ).resolves.toEqual({ prefs: DEFAULT_BLUESKY_LABEL_PREFS, fallback: true })
    expect(consumeBlueskyViewerModerationRead).not.toHaveBeenCalled()
  })

  it('answers the defaults once the viewer’s reads are spent', async () => {
    vi.mocked(consumeBlueskyViewerModerationRead).mockResolvedValue(false)
    await expect(
      getBlueskyLabelPrefsForViewer(database, actor)
    ).resolves.toEqual({ prefs: DEFAULT_BLUESKY_LABEL_PREFS, fallback: true })
    expect(readBlueskyLabelPrefs).not.toHaveBeenCalled()
  })

  it('answers the defaults when Bluesky does not answer in time', async () => {
    vi.mocked(readBlueskyLabelPrefs).mockResolvedValue(null)
    await expect(
      getBlueskyLabelPrefsForViewer(database, actor)
    ).resolves.toEqual({ prefs: DEFAULT_BLUESKY_LABEL_PREFS, fallback: true })
  })

  it('answers the defaults and logs when the agent cannot be made', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    vi.mocked(getBlueskyAgent).mockRejectedValue(new Error('no session'))
    await expect(
      getBlueskyLabelPrefsForViewer(database, actor)
    ).resolves.toEqual({ prefs: DEFAULT_BLUESKY_LABEL_PREFS, fallback: true })
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})
