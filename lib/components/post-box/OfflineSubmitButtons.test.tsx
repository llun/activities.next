/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'

import {
  OfflineSubmitButtons,
  OfflineSubmitCaption,
  getQueueDisabledReason
} from './OfflineSubmitButtons'

const REASON = "Videos stay as drafts. Post this when you're back online."
const BLUESKY_REASON =
  'Bluesky replies and quotes are posted right away, not queued.'

describe('getQueueDisabledReason', () => {
  it('blocks the queue for videos and Bluesky replies', () => {
    expect(getQueueDisabledReason([])).toBeUndefined()
    expect(getQueueDisabledReason([{ mediaType: 'image/png' }])).toBeUndefined()
    expect(
      getQueueDisabledReason([
        { mediaType: 'image/png' },
        { mediaType: 'video/mp4' }
      ])
    ).toBe(REASON)
    expect(getQueueDisabledReason([], { blueskyReply: true })).toBe(
      BLUESKY_REASON
    )
  })
})

describe('OfflineSubmitButtons', () => {
  it('offers Save draft and Send when online, each calling its own handler', () => {
    const onSaveDraft = vi.fn()
    const onQueue = vi.fn()
    render(
      <OfflineSubmitButtons
        disabled={false}
        onSaveDraft={onSaveDraft}
        onQueue={onQueue}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    expect(onSaveDraft).toHaveBeenCalledTimes(1)
    expect(onQueue).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Send when online' }))
    expect(onQueue).toHaveBeenCalledTimes(1)
  })

  it('keeps the queue button focusable and described by its reason, and never queues', () => {
    const onSaveDraft = vi.fn()
    const onQueue = vi.fn()
    render(
      <>
        <OfflineSubmitButtons
          disabled={false}
          queueDisabledReason={REASON}
          reasonId="reason"
          onSaveDraft={onSaveDraft}
          onQueue={onQueue}
        />
        <OfflineSubmitCaption
          state="offline"
          hasPoll={false}
          queueDisabledReason={REASON}
          reasonId="reason"
        />
      </>
    )
    const queue = screen.getByRole('button', { name: 'Send when online' })

    expect(queue).toHaveAttribute('aria-disabled', 'true')
    expect(queue).not.toBeDisabled()
    expect(queue).toHaveAccessibleDescription(REASON)
    queue.focus()
    expect(queue).toHaveFocus()
    fireEvent.click(queue)
    expect(onQueue).not.toHaveBeenCalled()
    // Save draft is unaffected.
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    expect(onSaveDraft).toHaveBeenCalledTimes(1)
  })

  it('has no aria-disabled when the queue is available', () => {
    render(
      <OfflineSubmitButtons
        disabled={false}
        onSaveDraft={vi.fn()}
        onQueue={vi.fn()}
      />
    )

    expect(
      screen.getByRole('button', { name: 'Send when online' })
    ).not.toHaveAttribute('aria-disabled')
  })
})

describe('OfflineSubmitCaption', () => {
  it.each([
    ['offline', "You're offline."],
    ['unreachable', "Can't reach the server."]
  ] as const)(
    'leads with the %s state in a part the status strip hides',
    (state, prefix) => {
      render(<OfflineSubmitCaption state={state} hasPoll={false} />)

      const lead = screen.getByText(prefix)
      // globals.css hides it wherever a status strip says the same thing:
      // md+ through the utility, a phone page with the strip by the marker.
      expect(lead).toHaveAttribute('data-offline-caption-state')
      expect(lead).toHaveClass('md:hidden')
      expect(lead.parentElement).toHaveTextContent(
        `${prefix} Posts you choose to send will go out when you're back online, while this app is open.`
      )
    }
  )

  it('shows the reason the queue is unavailable', () => {
    render(
      <OfflineSubmitCaption
        state="offline"
        hasPoll={false}
        queueDisabledReason={REASON}
        reasonId="reason"
      />
    )

    expect(screen.getByText(REASON)).toHaveAttribute('id', 'reason')
  })
})
