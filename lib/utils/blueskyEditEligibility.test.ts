import {
  BLUESKY_EDIT_REASONS,
  BLUESKY_EDIT_WINDOW_MS,
  type BlueskyEditSnapshot,
  formatBlueskyEditTimeLeft,
  getBlueskyEditEligibility
} from './blueskyEditEligibility'

const windowStart = 1_000_000
const base: BlueskyEditSnapshot = {
  isPoll: false,
  summary: null,
  sensitive: false,
  attachments: ['m1', 'm2']
}
const check = (
  after: Partial<BlueskyEditSnapshot>,
  {
    before = {},
    edited = false,
    now = windowStart + 60_000
  }: {
    before?: Partial<BlueskyEditSnapshot>
    edited?: boolean
    now?: number
  } = {}
) =>
  getBlueskyEditEligibility({
    windowStart,
    edited,
    before: { ...base, ...before },
    after: { ...base, ...after },
    now
  })

describe('getBlueskyEditEligibility', () => {
  it('allows a text edit inside the window and says how long is left', () => {
    expect(check({})).toEqual({
      ok: true,
      remainingMs: BLUESKY_EDIT_WINDOW_MS - 60_000
    })
  })

  it('closes the window at exactly five minutes', () => {
    expect(
      check({}, { now: windowStart + BLUESKY_EDIT_WINDOW_MS - 1 })
    ).toEqual({ ok: true, remainingMs: 1 })
    expect(check({}, { now: windowStart + BLUESKY_EDIT_WINDOW_MS })).toEqual({
      ok: false,
      reason: BLUESKY_EDIT_REASONS.windowOver
    })
  })

  it.each([
    ['a poll', {}, { before: { isPoll: true } }, BLUESKY_EDIT_REASONS.poll],
    ['a second edit', {}, { edited: true }, BLUESKY_EDIT_REASONS.alreadyEdited],
    [
      'an added image',
      { attachments: ['m1', 'm2', 'm3'] },
      {},
      BLUESKY_EDIT_REASONS.media
    ],
    [
      'a removed image',
      { attachments: ['m1'] },
      {},
      BLUESKY_EDIT_REASONS.media
    ],
    [
      'reordered images',
      { attachments: ['m2', 'm1'] },
      {},
      BLUESKY_EDIT_REASONS.media
    ],
    [
      'an added content warning',
      { summary: 'spoilers' },
      {},
      BLUESKY_EDIT_REASONS.contentWarning
    ],
    [
      'a removed content warning',
      { summary: '  ' },
      { before: { summary: 'spoilers' } },
      BLUESKY_EDIT_REASONS.contentWarning
    ],
    [
      'sensitive turned off on a post with images',
      { sensitive: false },
      { before: { sensitive: true } },
      BLUESKY_EDIT_REASONS.sensitiveOff
    ]
  ])('keeps %s here', (_name, after, options, reason) => {
    expect(check(after, options)).toEqual({ ok: false, reason })
  })

  it.each([
    ['a changed content warning text', { summary: 'new' }, { summary: 'old' }],
    ['sensitive turned on', { sensitive: true }, {}],
    [
      'sensitive turned off without images',
      { sensitive: false, attachments: [] },
      { sensitive: true, attachments: [] }
    ]
  ])('sends %s', (_name, after, before) => {
    expect(check(after, { before })).toMatchObject({ ok: true })
  })
})

describe('formatBlueskyEditTimeLeft', () => {
  it.each([
    [BLUESKY_EDIT_WINDOW_MS, '5:00'],
    [252_000, '4:12'],
    [251_001, '4:12'],
    [59_001, '1:00'],
    [1, '0:01'],
    [0, '0:00'],
    [-500, '0:00']
  ])('formats %i ms as %s', (ms, text) => {
    expect(formatBlueskyEditTimeLeft(ms)).toBe(text)
  })
})
