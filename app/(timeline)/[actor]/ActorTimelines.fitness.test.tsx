/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import { getAccountStatusesPage } from '@/lib/client'

import { ActorTimelines } from './ActorTimelines'
import {
  FIXED_CURRENT_TIME,
  createFitnessStatus,
  createStatus
} from './ActorTimelines.testUtils'

vi.mock('@/lib/client', () => ({
  getActorStatuses: vi.fn(),
  getAccountStatusesPage: vi.fn()
}))

vi.mock('@/lib/components/posts/posts', async () => ({
  Posts: (await import('./ActorTimelines.testUtils')).MockPosts
}))

const ACTOR_ID = 'https://local.example/users/me'
const post = 'https://local.example/statuses/post'
const run = (number: number) => `https://local.example/statuses/run-${number}`

const page = (ids: string[], nextMaxStatusId: string | null) => ({
  statuses: ids.map((id) => createFitnessStatus(id)),
  nextMaxStatusId,
  repliesTabStatusIds: []
})

describe('ActorTimelines Fitness tab', () => {
  const getPage = getAccountStatusesPage as jest.Mock

  beforeEach(() => {
    getPage.mockReset()
    window.history.replaceState(null, '', '/@me')
  })

  const openFitness = (fitnessFeedUrl: string | null = null) => {
    render(
      <ActorTimelines
        host="local.example"
        actorId={ACTOR_ID}
        statuses={[createStatus(post)]}
        attachments={[]}
        currentTime={FIXED_CURRENT_TIME}
        hasFitnessData
        fitnessFeedUrl={fitnessFeedUrl}
        statusPagination={{
          nextPageUrl: null,
          prevPageUrl: null,
          nextMaxStatusId: post
        }}
      />
    )
    fireEvent.click(screen.getByRole('radio', { name: 'Fitness' }))
  }

  it('asks for activities the loaded posts do not hold, and pages through them', async () => {
    getPage
      .mockResolvedValueOnce(page([run(1), run(2)], run(2)))
      .mockResolvedValueOnce(page([run(2), run(3)], null))
    openFitness()

    expect(screen.getByText('Loading fitness activities')).toBeInTheDocument()
    expect(
      screen.queryByText('No fitness activities yet')
    ).not.toBeInTheDocument()

    expect(await screen.findByText(run(1))).toBeInTheDocument()
    expect(screen.queryByText(post)).not.toBeInTheDocument()
    expect(getPage).toHaveBeenLastCalledWith({
      actorId: ACTOR_ID,
      maxStatusId: undefined,
      onlyFitness: true
    })

    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    expect(await screen.findByText(run(3))).toBeInTheDocument()
    expect(screen.getAllByText(run(2))).toHaveLength(1)
    expect(getPage).toHaveBeenLastCalledWith({
      actorId: ACTOR_ID,
      maxStatusId: run(2),
      onlyFitness: true
    })
    expect(
      screen.queryByRole('button', { name: 'Load more' })
    ).not.toBeInTheDocument()

    // The other tabs keep their own cursor, and coming back asks nothing new.
    fireEvent.click(screen.getByRole('radio', { name: 'Posts' }))
    expect(screen.getByRole('button', { name: 'Load more' })).toBeVisible()
    fireEvent.click(screen.getByRole('radio', { name: 'Fitness' }))
    expect(screen.getByText(run(3))).toBeInTheDocument()
    expect(getPage).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['links the RSS feed when it is public', `${ACTOR_ID}/fitness.rss`],
    ['has no RSS link when the feed is not public', null]
  ])('%s', async (_, feedUrl) => {
    getPage.mockResolvedValue(page([run(1)], null))
    openFitness(feedUrl)

    expect(await screen.findByText(run(1))).toBeInTheDocument()
    expect(
      screen
        .queryByRole('link', { name: 'Fitness RSS feed' })
        ?.getAttribute('href') ?? null
    ).toBe(feedUrl)
  })

  it('says there are none only after the server said so', async () => {
    getPage.mockResolvedValue(page([], null))
    openFitness()

    expect(
      await screen.findByText('No fitness activities yet')
    ).toBeInTheDocument()
    expect(getPage).toHaveBeenCalledTimes(1)
  })

  it('walks past a page whose posts the viewer may not read', async () => {
    getPage
      .mockResolvedValueOnce(page([], run(1)))
      .mockResolvedValueOnce(page([run(2)], null))
    openFitness()

    expect(await screen.findByText(run(2))).toBeInTheDocument()
    expect(getPage).toHaveBeenCalledTimes(2)
  })

  it('offers another try when the request fails', async () => {
    getPage
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(page([run(1)], null))
    openFitness()

    expect(
      await screen.findByText('Failed to load fitness activities')
    ).toBeInTheDocument()
    expect(getPage).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText(run(1))).toBeInTheDocument()
  })

  it('keeps likes in step and moves the cursor off a deleted post', async () => {
    getPage
      .mockResolvedValueOnce(page([run(1), run(2)], run(2)))
      .mockResolvedValueOnce(page([run(3)], null))
    openFitness()
    await screen.findByText(run(1))

    fireEvent.click(screen.getByTestId(`trigger-like-${run(1)}`))
    expect(screen.getByTestId(`like-flag-${run(1)}`)).toHaveTextContent(
      'true:1'
    )

    fireEvent.click(screen.getByTestId(`trigger-delete-${run(2)}`))
    expect(screen.queryByText(run(2))).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await waitFor(() =>
      expect(getPage).toHaveBeenLastCalledWith(
        expect.objectContaining({ maxStatusId: run(1) })
      )
    )
    expect(await screen.findByText(run(3))).toBeInTheDocument()
  })
})
