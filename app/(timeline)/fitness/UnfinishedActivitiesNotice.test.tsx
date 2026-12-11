/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import { retryFitnessImportBatch, retryFitnessProcessing } from '@/lib/client'

import {
  UnfinishedActivitiesNotice,
  type UnfinishedActivity
} from './UnfinishedActivitiesNotice'

const refresh = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh })
}))

vi.mock('@/lib/client', () => ({
  retryFitnessImportBatch: vi.fn(),
  retryFitnessProcessing: vi.fn()
}))

const activity = (
  id: string,
  state: UnfinishedActivity['state'],
  retry: UnfinishedActivity['retry'] = null
): UnfinishedActivity => ({ id, fileName: `${id}.fit`, state, retry })

describe('UnfinishedActivitiesNotice', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(retryFitnessImportBatch).mockResolvedValue({
      batchId: 'batch-1',
      retried: 1
    })
    vi.mocked(retryFitnessProcessing).mockResolvedValue({
      statusId: 's1',
      retried: 1
    })
  })

  it('renders nothing when every activity is counted', () => {
    const { container } = render(<UnfinishedActivitiesNotice activities={[]} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('counts them all past the limit, without per-state counts', () => {
    render(
      <UnfinishedActivitiesNotice
        activities={[
          activity('a', 'failed', { kind: 'batch', batchId: 'batch-1' }),
          activity('b', 'processing')
        ]}
        total={250}
      />
    )

    expect(
      screen.getByText('250 activities aren’t on your overview yet')
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Some couldn’t be processed or stopped while processing. They’re counted here once they finish.'
      )
    ).toBeInTheDocument()
  })

  it('sends a large Retry a few at a time', async () => {
    const pending: Array<() => void> = []
    vi.mocked(retryFitnessImportBatch).mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push(() => resolve({ batchId: 'b', retried: 1 }))
        })
    )
    render(
      <UnfinishedActivitiesNotice
        activities={Array.from({ length: 6 }, (_, index) =>
          activity(`f${index}`, 'failed', {
            kind: 'batch',
            batchId: `batch-${index}`
          })
        )}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() =>
      expect(retryFitnessImportBatch).toHaveBeenCalledTimes(4)
    )
    pending.splice(0).forEach((resolve) => resolve())
    await waitFor(() =>
      expect(retryFitnessImportBatch).toHaveBeenCalledTimes(6)
    )
    pending.splice(0).forEach((resolve) => resolve())
    await waitFor(() => expect(refresh).toHaveBeenCalled())
  })

  it('names a first activity while it processes, with no Retry', () => {
    render(
      <UnfinishedActivitiesNotice
        activities={[activity('morning-run', 'processing')]}
        isFirst
      />
    )

    expect(
      screen.getByText('Your first activity is processing')
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'morning-run.fit is being read. It shows up here when it finishes, usually within a minute.'
      )
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Review in Files' })
    ).toHaveAttribute('href', '/fitness/files')
    expect(
      screen.queryByRole('button', { name: 'Retry' })
    ).not.toBeInTheDocument()
    // Part of the page as loaded: it does not announce itself.
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(document.querySelector('[data-slot="alert"]')).toHaveAttribute(
      'data-tone',
      'info'
    )
  })

  it('counts several processing activities in blue', () => {
    render(
      <UnfinishedActivitiesNotice
        activities={[activity('a', 'processing'), activity('b', 'processing')]}
      />
    )

    expect(screen.getByText('2 activities are processing')).toBeInTheDocument()
  })

  it('turns amber and says what happened once one failed', () => {
    render(
      <UnfinishedActivitiesNotice
        activities={[
          activity('a', 'failed', { kind: 'status', statusId: 's1' }),
          activity('b', 'processing')
        ]}
      />
    )

    expect(
      screen.getByText('2 activities aren’t on your overview yet')
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'One couldn’t be processed and one is still processing. They’re counted here once they finish.'
      )
    ).toBeInTheDocument()
    expect(document.querySelector('[data-slot="alert"]')).toHaveAttribute(
      'data-tone',
      'warning'
    )
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('names a single stopped activity', () => {
    render(
      <UnfinishedActivitiesNotice
        activities={[
          activity('ride', 'stuck', { kind: 'batch', batchId: 'batch-1' })
        ]}
      />
    )

    expect(
      screen.getByText('An activity isn’t on your overview yet')
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'ride.fit stopped while processing. It’s counted here once it finishes.'
      )
    ).toBeInTheDocument()
  })

  it('retries each target once, then refreshes', async () => {
    render(
      <UnfinishedActivitiesNotice
        activities={[
          activity('a', 'failed', { kind: 'status', statusId: 's1' }),
          activity('b', 'stuck', { kind: 'batch', batchId: 'batch-1' }),
          activity('c', 'failed', { kind: 'batch', batchId: 'batch-1' })
        ]}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() => expect(refresh).toHaveBeenCalled())
    expect(retryFitnessProcessing).toHaveBeenCalledExactlyOnceWith('s1')
    expect(retryFitnessImportBatch).toHaveBeenCalledExactlyOnceWith(
      'batch-1',
      'private'
    )
  })

  it('says so when a retry fails', async () => {
    vi.mocked(retryFitnessProcessing).mockRejectedValue(new Error('nope'))
    render(
      <UnfinishedActivitiesNotice
        activities={[
          activity('a', 'failed', { kind: 'status', statusId: 's1' })
        ]}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    expect(
      await screen.findByText(
        'Some activities couldn’t be retried. Try again from Files.'
      )
    ).toBeInTheDocument()
  })

  it('offers no Retry when nothing can be retried', () => {
    render(
      <UnfinishedActivitiesNotice activities={[activity('a', 'failed')]} />
    )

    expect(
      screen.queryByRole('button', { name: 'Retry' })
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Review in Files' })
    ).toBeInTheDocument()
  })
})
