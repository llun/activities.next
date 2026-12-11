/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'

import { getFitnessProcessingState, retryFitnessProcessing } from '@/lib/client'
import { ApiRequestError } from '@/lib/client/http'
import type { Status, StatusNote } from '@/lib/types/domain/status'
import { StatusType } from '@/lib/types/domain/status'
import type { StatusFitnessFile } from '@/lib/types/domain/statusFitnessFile'

import { ActivityProcessingState } from './ActivityProcessingState'

const mockRefresh = vi.fn()
// One router for every render, as in the app, so the poll effect is not torn
// down and restarted by a new router each render.
const mockRouter = { push: vi.fn(), refresh: mockRefresh }

vi.mock('next/navigation', () => ({
  useRouter: () => mockRouter
}))

vi.mock('@/lib/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/client')>()),
  getFitnessProcessingState: vi.fn(),
  getStatusForWeb: vi.fn(),
  retryFitnessProcessing: vi.fn()
}))

const makeStatus = (fitness: Partial<StatusFitnessFile>): StatusNote => ({
  id: 'https://activities.local/users/llun/statuses/ride-1',
  url: 'https://activities.local/@llun/ride-1',
  actorId: 'https://activities.local/users/llun',
  actor: null,
  type: StatusType.enum.Note,
  text: 'Morning ride',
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
  fitness: {
    id: 'fit-1',
    fileName: 'ride.fit',
    fileType: 'fit',
    mimeType: 'application/vnd.ant.fit',
    bytes: 1024,
    url: '/api/v1/fitness-files/fit-1',
    ...fitness
  }
})

describe('ActivityProcessingState', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(getFitnessProcessingState).mockReset()
    vi.mocked(retryFitnessProcessing).mockReset()
    mockRefresh.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('renders nothing once the activity is ready', () => {
    const { container } = render(
      <ActivityProcessingState
        status={makeStatus({ processingStatus: 'completed' })}
        isOwner
      />
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('tells the owner their file is processing, and says which stage it is in', () => {
    render(
      <ActivityProcessingState
        status={makeStatus({ processingStatus: 'pending' })}
        isOwner
      />
    )

    expect(
      screen.getByText('Processing your activity file')
    ).toBeInTheDocument()
    expect(
      screen.getByText(/appear here when it finishes, usually within a minute/)
    ).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Waiting to process')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('tells everyone else the activity is processing, in their words', () => {
    render(
      <ActivityProcessingState
        status={makeStatus({ processingStatus: 'processing' })}
        isOwner={false}
      />
    )

    expect(screen.getByText('Processing this activity')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Processing the file')
  })

  it('refreshes the page once the file has finished', async () => {
    vi.mocked(getFitnessProcessingState).mockResolvedValue({
      processingStatus: 'completed',
      processingStuck: false
    } as Awaited<ReturnType<typeof getFitnessProcessingState>>)
    render(
      <ActivityProcessingState
        status={makeStatus({ processingStatus: 'processing' })}
        isOwner
      />
    )

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000)
    })

    expect(getFitnessProcessingState).toHaveBeenCalled()
    expect(mockRefresh).toHaveBeenCalled()
  })

  it('refreshes the page when the post is gone or hidden mid-wait', async () => {
    vi.mocked(getFitnessProcessingState).mockRejectedValue(
      new ApiRequestError('Not Found', 404)
    )
    render(
      <ActivityProcessingState
        status={makeStatus({ processingStatus: 'processing' })}
        isOwner={false}
      />
    )

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })

    expect(mockRefresh).toHaveBeenCalledTimes(1)
    expect(getFitnessProcessingState).toHaveBeenCalledTimes(1)
  })

  it("refreshes the page when the post is gone during the owner's Retry", async () => {
    vi.mocked(retryFitnessProcessing).mockResolvedValue({
      statusId: 'https://activities.local/users/llun/statuses/ride-1',
      retried: 1
    })
    vi.mocked(getFitnessProcessingState).mockRejectedValue(
      new ApiRequestError('Not Found', 404)
    )
    render(
      <ActivityProcessingState
        status={makeStatus({ processingStatus: 'failed' })}
        isOwner
      />
    )

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000)
    })

    expect(mockRefresh).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it.each([
    ['failed', {}, "Couldn't process this activity file", 'error'],
    [
      'stuck',
      { processingStatus: 'processing' as const, processingStuck: true },
      'Processing stopped before it finished',
      'warning'
    ]
  ])(
    'offers the owner a Retry for a %s file, as a standing alert',
    (_name, fitness, title, tone) => {
      render(
        <ActivityProcessingState
          status={makeStatus({ processingStatus: 'failed', ...fitness })}
          isOwner
        />
      )

      const alert = screen.getByText(title).closest('[data-slot="alert"]')
      expect(alert).toHaveAttribute('data-tone', tone)
      // Part of the page at load, so it does not announce itself.
      expect(alert).not.toHaveAttribute('role')
      expect(
        screen.getByText('Your original file is safe. Try again.')
      ).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
    }
  )

  it('turns a queued retry back into the processing panel, and back into the alert if it fails again', async () => {
    vi.mocked(retryFitnessProcessing).mockResolvedValue({
      statusId: 'https://activities.local/users/llun/statuses/ride-1',
      retried: 1
    })
    vi.mocked(getFitnessProcessingState).mockResolvedValue({
      processingStatus: 'failed',
      processingStuck: false
    } as Awaited<ReturnType<typeof getFitnessProcessingState>>)
    const { getStatusForWeb } = await import('@/lib/client')
    vi.mocked(getStatusForWeb).mockResolvedValue(
      makeStatus({ processingStatus: 'failed' }) as Status
    )
    render(
      <ActivityProcessingState
        status={makeStatus({ processingStatus: 'failed' })}
        isOwner
      />
    )

    const retryButton = screen.getByRole('button', { name: 'Retry' })
    retryButton.focus()
    await act(async () => {
      fireEvent.click(retryButton)
    })

    // The post's own Retry: it sends the post once the rerun finishes.
    expect(retryFitnessProcessing).toHaveBeenCalledWith(
      'https://activities.local/users/llun/statuses/ride-1',
      { publish: true }
    )
    expect(
      screen.getByText('Processing your activity file')
    ).toBeInTheDocument()
    // The pressed button is gone: focus stays on the retry's place in the
    // page, and the region that was already there says the retry started.
    const scope = screen.getByText('Trying again.').parentElement
    expect(scope).toHaveFocus()
    expect(screen.getAllByRole('status')[0]).toHaveTextContent('Trying again.')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000)
    })

    expect(
      screen.getByText("Couldn't process this activity file")
    ).toBeInTheDocument()
    // The retried job failing is news: it announces itself, and focus goes
    // back to the Retry.
    expect(screen.getByRole('alert')).toHaveTextContent(
      "The retry didn't work. Try again in a few minutes."
    )
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Retry' })).toHaveFocus()
  })

  it('does not take focus when the page merely shows the failure', () => {
    render(
      <ActivityProcessingState
        status={makeStatus({ processingStatus: 'failed' })}
        isOwner
      />
    )

    expect(document.body).toHaveFocus()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('says why a Retry could not be queued', async () => {
    vi.mocked(retryFitnessProcessing).mockRejectedValue(new Error('nope'))
    render(
      <ActivityProcessingState
        status={makeStatus({ processingStatus: 'failed' })}
        isOwner
      />
    )

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    })

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Retry failed. Please try again.'
    )
  })

  it.each([
    ['failed', { processingStatus: 'failed' as const }],
    [
      'stuck',
      { processingStatus: 'processing' as const, processingStuck: true }
    ]
  ])(
    'gives everyone else a quiet note for a %s file, with no Retry and no alert',
    (_name, fitness) => {
      render(
        <ActivityProcessingState status={makeStatus(fitness)} isOwner={false} />
      )

      expect(
        screen.getByText("Activity details aren't available")
      ).toBeInTheDocument()
      expect(screen.queryByRole('button')).not.toBeInTheDocument()
      expect(document.querySelector('[data-slot="alert"]')).toBeNull()
    }
  )
})
