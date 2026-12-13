/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'

import { retryBlueskyCrosspost } from '@/lib/client'

import { CrosspostFailedChip } from './crosspost-failed-chip'

vi.mock('@/lib/client', () => ({
  retryBlueskyCrosspost: vi.fn()
}))

describe('CrosspostFailedChip', () => {
  beforeEach(() => {
    vi.mocked(retryBlueskyCrosspost).mockReset()
  })

  it('shows a failed copy on the card with its reason and a Retry', () => {
    render(
      <CrosspostFailedChip
        statusId="status-1"
        crosspost={{ state: 'failed', url: null, error: 'Rate limited' }}
      />
    )
    expect(screen.getByText('Not on Bluesky')).toHaveAttribute(
      'title',
      'Rate limited'
    )
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
  })

  it('retries and goes away once the copy is posted', async () => {
    vi.mocked(retryBlueskyCrosspost).mockResolvedValue({
      state: 'posted',
      url: 'https://bsky.app/profile/x/post/1',
      error: null
    })
    render(
      <CrosspostFailedChip
        statusId="status-1"
        crosspost={{ state: 'failed', url: null, error: null }}
      />
    )
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    })
    expect(retryBlueskyCrosspost).toHaveBeenCalledWith('status-1')
    expect(screen.queryByText('Not on Bluesky')).not.toBeInTheDocument()
  })

  it('keeps the chip with the new reason when the retry fails', async () => {
    vi.mocked(retryBlueskyCrosspost).mockRejectedValue(
      new Error('Bluesky is down')
    )
    render(
      <CrosspostFailedChip
        statusId="status-1"
        crosspost={{ state: 'failed', url: null, error: null }}
      />
    )
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    })
    expect(screen.getByText('Not on Bluesky')).toHaveAttribute(
      'title',
      'Bluesky is down'
    )
  })
})
