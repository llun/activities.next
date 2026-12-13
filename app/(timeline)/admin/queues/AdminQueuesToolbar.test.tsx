/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  clearDiscardedJobs,
  dropAllDeadLetterJobs,
  retryAllDeadLetterJobs
} from '@/app/(timeline)/admin/queues/actions'

import { AdminQueuesToolbar } from './AdminQueuesToolbar'

vi.mock('@/app/(timeline)/admin/queues/actions', () => ({
  retryAllDeadLetterJobs: vi.fn().mockResolvedValue({ success: true }),
  clearDiscardedJobs: vi.fn().mockResolvedValue({ success: true }),
  dropAllDeadLetterJobs: vi.fn().mockResolvedValue({ success: true })
}))

describe('AdminQueuesToolbar', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const confirmIn = async (name: string) => {
    const dialog = screen.getByRole('dialog')
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name }))
    })
  }

  it('renders nothing when all counts are 0', () => {
    const { container } = render(
      <AdminQueuesToolbar allCount={0} failedCount={0} discardedCount={0} />
    )
    expect(container.firstChild).toBeNull()
  })

  it('asks before retrying every failed job, then runs it', async () => {
    render(
      <AdminQueuesToolbar allCount={3} failedCount={3} discardedCount={0} />
    )

    fireEvent.click(
      screen.getByRole('button', { name: /retry all failed \(3\)/i })
    )
    expect(
      screen.getByRole('dialog', { name: 'Retry 3 failed jobs?' })
    ).toBeInTheDocument()
    expect(retryAllDeadLetterJobs).not.toHaveBeenCalled()

    await confirmIn('Retry all')
    expect(retryAllDeadLetterJobs).toHaveBeenCalledTimes(1)
  })

  it('asks before deleting discarded jobs, then runs it', async () => {
    render(
      <AdminQueuesToolbar allCount={2} failedCount={0} discardedCount={2} />
    )

    fireEvent.click(
      screen.getByRole('button', { name: /clear discarded \(2\)/i })
    )
    expect(
      screen.getByRole('dialog', { name: 'Delete 2 discarded jobs?' })
    ).toBeInTheDocument()
    expect(clearDiscardedJobs).not.toHaveBeenCalled()

    await confirmIn('Delete discarded jobs')
    expect(clearDiscardedJobs).toHaveBeenCalledTimes(1)
  })

  it('asks before dropping every message, then runs it', async () => {
    render(
      <AdminQueuesToolbar allCount={5} failedCount={3} discardedCount={2} />
    )

    fireEvent.click(
      screen.getByRole('button', { name: /drop all messages \(5\)/i })
    )
    expect(dropAllDeadLetterJobs).not.toHaveBeenCalled()

    await confirmIn('Drop all messages')
    expect(dropAllDeadLetterJobs).toHaveBeenCalledTimes(1)
  })

  it('does not drop anything when the question is cancelled', async () => {
    render(
      <AdminQueuesToolbar allCount={5} failedCount={3} discardedCount={2} />
    )

    fireEvent.click(
      screen.getByRole('button', { name: /drop all messages \(5\)/i })
    )
    await confirmIn('Cancel')

    expect(dropAllDeadLetterJobs).not.toHaveBeenCalled()
  })

  it('keeps the question open with the refusal when the queue says no', async () => {
    vi.mocked(dropAllDeadLetterJobs).mockResolvedValueOnce({
      success: false,
      error: 'Queue is read-only'
    })
    render(
      <AdminQueuesToolbar allCount={5} failedCount={0} discardedCount={0} />
    )

    fireEvent.click(
      screen.getByRole('button', { name: /drop all messages \(5\)/i })
    )
    await confirmIn('Drop all messages')

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Queue is read-only'
    )
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })
})
