/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'

import { retryFitnessProcessing } from '@/lib/client'
import { createDeferred } from '@/lib/testing/deferred'
import { Status, StatusNote, StatusType } from '@/lib/types/domain/status'
import type { StatusFitnessFile } from '@/lib/types/domain/statusFitnessFile'

import { RetryFitnessButton } from './retry-fitness-button'

vi.mock('@/lib/client', () => ({
  retryFitnessProcessing: vi.fn()
}))

let latestOnSettled: ((refreshed: Status | null) => void) | undefined

vi.mock('./fitness-processing-progress', () => ({
  FitnessProcessingProgress: ({
    statusId,
    initialProcessingStatus,
    onSettled
  }: {
    statusId: string
    initialProcessingStatus: string
    onSettled?: (refreshed: Status | null) => void
  }) => {
    latestOnSettled = onSettled
    return (
      <div
        data-testid="fitness-progress"
        data-status-id={statusId}
        data-initial-status={initialProcessingStatus}
      />
    )
  }
}))

const statusId = 'https://activities.local/users/llun/statuses/run-1'

const makeSettledStatus = (
  fitness?: Partial<StatusFitnessFile>
): StatusNote => ({
  id: statusId,
  url: 'https://activities.local/@llun/run-1',
  actorId: 'https://activities.local/users/llun',
  actor: null,
  type: StatusType.enum.Note,
  text: 'Morning run',
  summary: null,
  to: [],
  cc: [],
  edits: [],
  reply: '',
  replies: [],
  actorAnnounceStatusId: null,
  isActorLiked: false,
  isActorBookmarked: false,
  isLocalActor: true,
  totalLikes: 0,
  totalShares: 0,
  attachments: [],
  tags: [],
  createdAt: 1_000,
  updatedAt: 1_000,
  ...(fitness
    ? {
        fitness: {
          id: 'fit-1',
          fileName: 'run.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024,
          url: '/api/v1/fitness-files/fit-1',
          ...fitness
        }
      }
    : {})
})

describe('RetryFitnessButton', () => {
  beforeEach(() => {
    // mockReset (not clearAllMocks) so no unused mock...Once value leaks
    // from one test into the next.
    vi.mocked(retryFitnessProcessing).mockReset()
    latestOnSettled = undefined
  })

  it.each([
    ['failed', /Couldn't process this activity file/],
    ['stuck', /Processing stopped before it finished/],
    ['map-missing', /route map image is missing/],
    ['map-stale', /previous one/]
  ] as const)('explains the %s variant', (variant, text) => {
    render(<RetryFitnessButton statusId={statusId} variant={variant} />)

    expect(screen.getByText(text)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
  })

  it('defaults to the failed explanation', () => {
    render(<RetryFitnessButton statusId={statusId} />)

    expect(
      screen.getByText(/Couldn't process this activity file/)
    ).toBeInTheDocument()
  })

  it('queues a retry for the status and confirms it', async () => {
    ;(retryFitnessProcessing as jest.Mock).mockResolvedValue(undefined)
    render(<RetryFitnessButton statusId={statusId} />)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    })

    // The post's own Retry sends the post once the rerun finishes.
    expect(retryFitnessProcessing).toHaveBeenCalledWith(statusId, {
      publish: true
    })
    expect(screen.getByTestId('fitness-progress')).toHaveAttribute(
      'data-initial-status',
      'pending'
    )
    expect(
      screen.queryByRole('button', { name: 'Retry' })
    ).not.toBeInTheDocument()
  })

  it.each([
    ['failed', 'pending'],
    ['stuck', 'pending'],
    ['map-missing', 'processing'],
    ['map-stale', 'processing']
  ] as const)(
    'polls the retried %s variant from %s',
    async (variant, initialStatus) => {
      ;(retryFitnessProcessing as jest.Mock).mockResolvedValue(undefined)
      render(<RetryFitnessButton statusId={statusId} variant={variant} />)

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
      })

      const progress = screen.getByTestId('fitness-progress')
      expect(progress).toHaveAttribute('data-status-id', statusId)
      expect(progress).toHaveAttribute('data-initial-status', initialStatus)
    }
  )

  it('disables the button while the retry is being queued', async () => {
    const deferred = createDeferred<void>()
    ;(retryFitnessProcessing as jest.Mock).mockReturnValue(deferred.promise)
    render(<RetryFitnessButton statusId={statusId} />)

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(screen.getByRole('button', { name: 'Retry' })).toBeDisabled()

    await act(async () => {
      deferred.resolve()
    })
    expect(screen.getByTestId('fitness-progress')).toBeInTheDocument()
  })

  it('shows an error and re-enables the button when queueing fails', async () => {
    ;(retryFitnessProcessing as jest.Mock).mockRejectedValue(
      new Error('network down')
    )
    render(<RetryFitnessButton statusId={statusId} />)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    })

    expect(screen.getByText('Retry failed. Please try again.')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
  })

  it('clears a previous error as soon as the next retry starts', async () => {
    const second = createDeferred<void>()
    ;(retryFitnessProcessing as jest.Mock)
      .mockRejectedValueOnce(new Error('network down'))
      .mockReturnValueOnce(second.promise)
    render(<RetryFitnessButton statusId={statusId} />)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    })
    expect(screen.getByText('Retry failed. Please try again.')).toBeVisible()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    })

    // The second call is still pending: the old error must already be gone.
    expect(retryFitnessProcessing).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('button', { name: 'Retry' })).toBeDisabled()
    expect(
      screen.queryByText('Retry failed. Please try again.')
    ).not.toBeInTheDocument()

    await act(async () => {
      second.resolve()
    })
    expect(screen.getByTestId('fitness-progress')).toBeInTheDocument()
  })

  it('stops the click from reaching a parent handler or following a parent link', async () => {
    ;(retryFitnessProcessing as jest.Mock).mockResolvedValue(undefined)
    const onParentClick = vi.fn()
    render(
      <div onClick={onParentClick}>
        <RetryFitnessButton statusId={statusId} />
      </div>
    )

    let notCancelled = true
    await act(async () => {
      // fireEvent returns false when preventDefault() was called.
      notCancelled = fireEvent.click(
        screen.getByRole('button', { name: 'Retry' })
      )
    })

    expect(notCancelled).toBe(false)
    expect(onParentClick).not.toHaveBeenCalled()
  })

  it.each([
    {
      label: 'null',
      variant: 'failed' as const,
      refreshed: null,
      expectedText: /Couldn't process this activity file/,
      // The status is gone: nothing to report about the retry.
      expectedError: null
    },
    {
      label: 'failed',
      variant: 'failed' as const,
      refreshed: makeSettledStatus({ processingStatus: 'failed' }),
      expectedText: /Couldn't process this activity file/,
      expectedError: "The retry didn't work. Try again in a few minutes."
    },
    {
      label: 'stuck',
      variant: 'stuck' as const,
      refreshed: makeSettledStatus({
        processingStatus: 'processing',
        processingStuck: true
      }),
      expectedText: /Processing stopped before it finished/,
      expectedError: "The retry didn't work. Try again in a few minutes."
    },
    {
      label: 'mapFailure',
      variant: 'map-missing' as const,
      refreshed: makeSettledStatus({
        processingStatus: 'completed',
        mapFailure: 'missing'
      }),
      expectedText: /route map image is missing/,
      expectedError: "The retry didn't work. Try again in a few minutes."
    }
  ])(
    'restores the failure notice and enabled Retry button when progress settles with $label',
    async ({ variant, refreshed, expectedText, expectedError }) => {
      ;(retryFitnessProcessing as jest.Mock).mockResolvedValue(undefined)
      render(<RetryFitnessButton statusId={statusId} variant={variant} />)

      const retry = screen.getByRole('button', { name: 'Retry' })
      retry.focus()
      await act(async () => {
        fireEvent.click(retry)
      })

      expect(screen.getByTestId('fitness-progress')).toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: 'Retry' })
      ).not.toBeInTheDocument()
      // The pressed button is gone: focus stays in the retry's place, and the
      // status region that was already mounted says the retry started.
      expect(screen.getByRole('status')).toHaveTextContent('Trying again.')
      expect(screen.getByRole('status').parentElement).toHaveFocus()

      act(() => {
        latestOnSettled?.(refreshed)
      })

      expect(screen.queryByTestId('fitness-progress')).not.toBeInTheDocument()
      expect(screen.getByText(expectedText)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
      expect(screen.getByRole('button', { name: 'Retry' })).toHaveFocus()
      if (expectedError) {
        expect(screen.getByRole('alert')).toHaveTextContent(expectedError)
      } else {
        expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      }
    }
  )

  it.each([
    ['failed', makeSettledStatus({ processingStatus: 'completed' })],
    ['stuck', makeSettledStatus({ processingStatus: 'completed' })],
    [
      'failed',
      makeSettledStatus({
        processingStatus: 'completed',
        mapFailure: 'missing'
      })
    ],
    ['map-missing', makeSettledStatus({ processingStatus: 'completed' })],
    ['map-stale', makeSettledStatus({ processingStatus: 'completed' })]
  ] as const)(
    'keeps the progress bar when %s settles as completed',
    async (variant, refreshed) => {
      ;(retryFitnessProcessing as jest.Mock).mockResolvedValue(undefined)
      render(<RetryFitnessButton statusId={statusId} variant={variant} />)

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
      })

      act(() => {
        latestOnSettled?.(refreshed)
      })

      expect(screen.getByTestId('fitness-progress')).toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: 'Retry' })
      ).not.toBeInTheDocument()
    }
  )
})
