/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import { votePoll } from '@/lib/client'
import { StatusPoll, StatusType } from '@/lib/types/domain/status'

import { MAX_TIMER_DELAY_MS, Poll } from './poll'

vi.mock('@/lib/client', () => ({
  votePoll: vi.fn()
}))

const mockVotePoll = vi.mocked(votePoll)

const currentTime = new Date('2026-04-26T10:00:00.000Z').getTime()

const pollStatus: StatusPoll = {
  id: 'https://activities.local/statuses/poll-1',
  actorId: 'https://activities.local/actors/llun',
  actor: null,
  to: [],
  cc: [],
  edits: [],
  isLocalActor: true,
  createdAt: currentTime,
  updatedAt: currentTime,
  type: StatusType.enum.Poll,
  url: 'https://activities.local/@llun/poll-1',
  text: 'Question',
  summary: null,
  reply: '',
  replies: [],
  actorAnnounceStatusId: null,
  isActorLiked: false,
  isActorBookmarked: false,
  totalLikes: 0,
  totalShares: 0,
  attachments: [],
  tags: [],
  choices: [
    {
      statusId: 'https://activities.local/statuses/poll-1',
      title: 'First',
      totalVotes: 0,
      createdAt: currentTime,
      updatedAt: currentTime
    },
    {
      statusId: 'https://activities.local/statuses/poll-1',
      title: 'Second',
      totalVotes: 0,
      createdAt: currentTime,
      updatedAt: currentTime
    }
  ],
  endAt: currentTime + 30_000,
  pollType: 'oneOf'
}

describe('Poll', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(currentTime))
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('shows an error and keeps the selection when voting fails', async () => {
    mockVotePoll.mockRejectedValueOnce(new Error('vote failed'))

    render(
      <Poll
        status={pollStatus}
        currentTime={currentTime}
        currentActorId="https://activities.local/actors/llun"
      />
    )

    const firstChoice = screen.getByLabelText('First')
    fireEvent.click(firstChoice)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Vote' }))
    })

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Failed to submit vote. Please try again.'
    )
    expect(firstChoice).toBeChecked()
  })

  it('updates poll availability when the poll reaches its end time', () => {
    render(
      <Poll
        status={pollStatus}
        currentTime={currentTime}
        currentActorId="https://activities.local/actors/llun"
      />
    )

    expect(screen.getByRole('button', { name: 'Vote' })).toBeInTheDocument()
    expect(vi.getTimerCount()).toBe(1)

    act(() => {
      vi.setSystemTime(new Date(pollStatus.endAt))
      vi.advanceTimersByTime(pollStatus.endAt - currentTime)
    })

    expect(screen.getByText('Poll closed')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Vote' })
    ).not.toBeInTheDocument()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('syncs poll availability when currentTime prop changes', () => {
    const { rerender } = render(
      <Poll
        status={pollStatus}
        currentTime={currentTime}
        currentActorId="https://activities.local/actors/llun"
      />
    )

    expect(screen.getByRole('button', { name: 'Vote' })).toBeInTheDocument()

    rerender(
      <Poll
        status={pollStatus}
        currentTime={pollStatus.endAt}
        currentActorId="https://activities.local/actors/llun"
      />
    )

    expect(screen.getByText('Poll closed')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Vote' })
    ).not.toBeInTheDocument()
  })

  it('does not start a timer for already closed polls', () => {
    render(
      <Poll
        status={{
          ...pollStatus,
          endAt: currentTime - 1_000
        }}
        currentTime={currentTime}
        currentActorId="https://activities.local/actors/llun"
      />
    )

    expect(screen.getByText('Poll closed')).toBeInTheDocument()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('updates choices and percentages immediately upon successful vote', async () => {
    const updatedChoices = [
      {
        statusId: pollStatus.id,
        title: 'First',
        totalVotes: 1,
        createdAt: currentTime,
        updatedAt: currentTime
      },
      {
        statusId: pollStatus.id,
        title: 'Second',
        totalVotes: 0,
        createdAt: currentTime,
        updatedAt: currentTime
      }
    ]
    mockVotePoll.mockResolvedValueOnce({
      status: {
        ...pollStatus,
        choices: updatedChoices,
        ownVotes: [0]
      }
    })

    render(
      <Poll
        status={pollStatus}
        currentTime={currentTime}
        currentActorId="https://activities.local/actors/llun"
      />
    )

    const firstChoice = screen.getByLabelText('First')
    fireEvent.click(firstChoice)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Vote' }))
    })

    // Once voted, it renders results
    expect(screen.getByText('100%')).toBeInTheDocument()
    expect(screen.getByText('0%')).toBeInTheDocument()
    expect(screen.getByText(/1 vote/)).toBeInTheDocument()
  })

  it('renders custom emoji images in poll choices', () => {
    const statusWithEmoji: StatusPoll = {
      ...pollStatus,
      tags: [
        {
          id: 'tag-1',
          statusId: pollStatus.id,
          type: 'emoji',
          name: ':blobcat:',
          value: 'https://example.com/blobcat.png',
          createdAt: currentTime,
          updatedAt: currentTime
        }
      ],
      choices: [
        {
          statusId: pollStatus.id,
          title: 'Option :blobcat:',
          totalVotes: 0,
          createdAt: currentTime,
          updatedAt: currentTime
        }
      ]
    }

    render(
      <Poll
        status={statusWithEmoji}
        currentTime={currentTime}
        currentActorId="https://activities.local/actors/llun"
      />
    )

    const img = screen.getByRole('img', { name: ':blobcat:' })
    expect(img).toBeInTheDocument()
    expect(img).toHaveAttribute('src', 'https://example.com/blobcat.png')
    expect(screen.getByText(/Option/)).toBeInTheDocument()
  })

  it('handles poll durations exceeding 32-bit signed integer timer limit (~24.8 days)', () => {
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000
    const longPollStatus: StatusPoll = {
      ...pollStatus,
      endAt: currentTime + thirtyDaysMs
    }

    render(
      <Poll
        status={longPollStatus}
        currentTime={currentTime}
        currentActorId="https://activities.local/actors/llun"
      />
    )

    expect(screen.getByRole('button', { name: 'Vote' })).toBeInTheDocument()
    expect(vi.getTimerCount()).toBe(1)

    act(() => {
      vi.advanceTimersByTime(MAX_TIMER_DELAY_MS + 1000)
    })

    expect(screen.getByRole('button', { name: 'Vote' })).toBeInTheDocument()
    expect(screen.queryByText('Poll closed')).not.toBeInTheDocument()
    expect(vi.getTimerCount()).toBe(1)

    act(() => {
      vi.advanceTimersByTime(thirtyDaysMs - (MAX_TIMER_DELAY_MS + 1000))
    })

    expect(screen.getByText('Poll closed')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Vote' })
    ).not.toBeInTheDocument()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('clears scheduled timer on unmount for long polls', () => {
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000
    const longPollStatus: StatusPoll = {
      ...pollStatus,
      endAt: currentTime + thirtyDaysMs
    }

    const { unmount } = render(
      <Poll
        status={longPollStatus}
        currentTime={currentTime}
        currentActorId="https://activities.local/actors/llun"
      />
    )

    expect(vi.getTimerCount()).toBe(1)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('wraps long choices instead of cutting them off, and votes with the kit button', () => {
    const { container } = render(
      <Poll
        status={pollStatus}
        currentTime={currentTime}
        currentActorId="actor-1"
      />
    )
    expect(container.querySelector('.truncate')).toBeNull()
    expect(screen.getByRole('button', { name: 'Vote' })).toHaveAttribute(
      'data-slot',
      'button'
    )
  })
})
