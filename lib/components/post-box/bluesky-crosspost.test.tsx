/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import {
  BLUESKY_EDIT_REASONS,
  BLUESKY_EDIT_WINDOW_MS,
  type BlueskyEditSnapshot
} from '@/lib/utils/blueskyEditEligibility'

import {
  BLUESKY_EDITS_OFF_MESSAGE,
  BlueskyCrosspostToggle,
  BlueskyEditNote
} from './bluesky-crosspost'

const REASON = 'Only public posts go to Bluesky.'

const toggle = () =>
  screen.getByRole('button', { name: 'Also post to Bluesky' })

describe('BlueskyCrosspostToggle', () => {
  afterEach(cleanup)

  it.each([
    { description: 'off', checked: false, pressed: 'false' },
    { description: 'on', checked: true, pressed: 'true' }
  ])('says it is $description through its pressed state', (row) => {
    render(<BlueskyCrosspostToggle checked={row.checked} onToggle={vi.fn()} />)

    expect(toggle()).toHaveAttribute('aria-pressed', row.pressed)
    // A press must never submit the composer's form.
    expect(toggle()).toHaveAttribute('type', 'button')
  })

  it('is a muted outline when off and a filled butterfly on the orange tint when on', () => {
    const { rerender } = render(
      <BlueskyCrosspostToggle checked={false} onToggle={vi.fn()} />
    )
    const icon = () => toggle().querySelector('.lucide-bluesky')
    expect(icon()).toBeInTheDocument()
    expect(icon()).not.toHaveClass('fill-current')
    expect(toggle()).toHaveClass('text-muted-foreground')
    expect(toggle()).not.toHaveClass('bg-primary/10')
    expect(toggle()).not.toHaveClass('opacity-50')

    rerender(<BlueskyCrosspostToggle checked onToggle={vi.fn()} />)
    // Filled as well as tinted, so the state is not colour alone.
    expect(icon()).toHaveClass('fill-current')
    expect(toggle()).toHaveClass('bg-primary/10', 'text-primary')
    expect(toggle()).not.toHaveClass('text-muted-foreground')
  })

  it('asks to be toggled once per press', () => {
    const onToggle = vi.fn()
    render(<BlueskyCrosspostToggle checked onToggle={onToggle} />)

    fireEvent.click(toggle())
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  it('stays reachable and gives the reason when the post cannot be cross-posted', () => {
    const onToggle = vi.fn()
    render(
      <BlueskyCrosspostToggle
        checked
        disabledReason={REASON}
        onToggle={onToggle}
      />
    )

    // Not `disabled`: hover and focus must still reach it to give the reason.
    expect(toggle()).toBeEnabled()
    expect(toggle()).toHaveAttribute('aria-disabled', 'true')
    // On for the account, but this post will not go there: never shown as on.
    expect(toggle()).toHaveAttribute('aria-pressed', 'false')
    expect(toggle().querySelector('.lucide-bluesky')).not.toHaveClass(
      'fill-current'
    )
    // Greyed out: the off look, dimmed, and not offered as pressable.
    expect(toggle()).toHaveClass(
      'text-muted-foreground',
      'opacity-50',
      'cursor-not-allowed'
    )
    expect(toggle()).not.toHaveClass('bg-primary/10')
    // The description is hidden text of its own, linked by id: `title` alone
    // would also satisfy toHaveAccessibleDescription, and a screen reader does
    // not reliably read it.
    const description = screen.getByText(REASON)
    expect(description).toHaveClass('sr-only')
    expect(toggle()).toHaveAttribute('aria-describedby', description.id)
    expect(toggle()).toHaveAttribute('title', REASON)

    fireEvent.click(toggle())
    expect(onToggle).not.toHaveBeenCalled()
  })

  it('cannot be pressed while disabled', () => {
    const onToggle = vi.fn()
    render(<BlueskyCrosspostToggle checked disabled onToggle={onToggle} />)

    expect(toggle()).toBeDisabled()
    fireEvent.click(toggle())
    expect(onToggle).not.toHaveBeenCalled()
  })
})

describe('BlueskyEditNote', () => {
  const start = Date.UTC(2026, 11, 16, 9, 0, 0)
  const snapshot: BlueskyEditSnapshot = {
    isPoll: false,
    summary: null,
    sensitive: false,
    attachments: ['m1']
  }
  const crosspost = {
    state: 'posted' as const,
    url: 'https://bsky.app/profile/did:plc:x/post/1',
    error: null,
    editWindowStart: start,
    editState: null
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(start + 48_000)
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('counts down the time Bluesky still takes the edit, then says why it stays here', () => {
    render(
      <BlueskyEditNote
        crosspost={crosspost}
        before={snapshot}
        after={snapshot}
      />
    )
    expect(
      screen.getByText('Also updates Bluesky · 4:12 left')
    ).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(1_000)
    })
    expect(
      screen.getByText('Also updates Bluesky · 4:11 left')
    ).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(BLUESKY_EDIT_WINDOW_MS - 49_000 - 1_000)
    })
    expect(
      screen.getByText('Also updates Bluesky · 0:01 left')
    ).toBeInTheDocument()
    act(() => {
      vi.advanceTimersByTime(1_000)
    })
    const reason = screen.getByText(
      `Stays here: ${BLUESKY_EDIT_REASONS.windowOver}`
    )
    expect(reason).toHaveClass('text-warning-text')
  })

  it.each([
    [
      'the images change',
      { ...snapshot, attachments: ['m1', 'm2'] },
      BLUESKY_EDIT_REASONS.media
    ],
    [
      'a content warning is added',
      { ...snapshot, summary: 'spoilers' },
      BLUESKY_EDIT_REASONS.contentWarning
    ]
  ])('says why the edit stays here when %s', (_name, after, reason) => {
    render(
      <BlueskyEditNote crosspost={crosspost} before={snapshot} after={after} />
    )
    expect(screen.getByText(`Stays here: ${reason}`)).toBeInTheDocument()
  })

  it('says a second edit stays here', () => {
    render(
      <BlueskyEditNote
        crosspost={{ ...crosspost, editState: 'shown' }}
        before={snapshot}
        after={snapshot}
      />
    )
    expect(
      screen.getByText(`Stays here: ${BLUESKY_EDIT_REASONS.alreadyEdited}`)
    ).toBeInTheDocument()
  })

  it('says edits are not sent when sending them is off', () => {
    render(
      <BlueskyEditNote
        crosspost={{ ...crosspost, editWindowStart: null }}
        before={snapshot}
        after={snapshot}
      />
    )
    expect(screen.getByText(BLUESKY_EDITS_OFF_MESSAGE)).toBeInTheDocument()
  })

  it('gives the copy’s own reason when it already turned an edit away', () => {
    render(
      <BlueskyEditNote
        crosspost={{
          ...crosspost,
          editState: 'skipped',
          editReason: BLUESKY_EDIT_REASONS.media
        }}
        before={snapshot}
        after={snapshot}
      />
    )
    expect(
      screen.getByText(`Stays here: ${BLUESKY_EDIT_REASONS.media}`)
    ).toBeInTheDocument()
  })

  it('shows nothing for a copy that is not posted', () => {
    const { container } = render(
      <BlueskyEditNote
        crosspost={{ ...crosspost, state: 'failed' }}
        before={snapshot}
        after={snapshot}
      />
    )
    expect(container).toBeEmptyDOMElement()
  })
})
