/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import {
  NOW,
  heldPost,
  profile
} from '@/lib/components/drafts/draftFixtures.testUtils'
import type { HeldPost } from '@/lib/types/mastodon/heldPost'

import { DraftsPage } from './DraftsPage'

vi.mock('@/lib/components/drafts/DraftsList', () => ({
  DraftsList: (props: {
    host: string
    currentTime: number
    hideEmpty: boolean
  }) => (
    <p data-testid="list" data-hide-empty={props.hideEmpty}>
      {`${props.host} ${props.currentTime}`}
    </p>
  )
}))
const setHeldPostIds = vi.fn()
vi.mock('@/lib/components/drafts/DraftsProvider', () => ({
  useDrafts: () => ({ setHeldPostIds })
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

describe('DraftsPage', () => {
  beforeEach(() => {
    setHeldPostIds.mockClear()
  })

  it('titles the page, notes where drafts live and renders the list', () => {
    render(<DraftsPage host="llun.test" profile={profile} currentTime={NOW} />)

    expect(
      screen.getByRole('heading', { level: 1, name: 'Drafts' })
    ).toBeInTheDocument()
    expect(screen.getByText('Kept on this device')).toBeInTheDocument()
    expect(screen.getByTestId('list')).toHaveTextContent(`llun.test ${NOW}`)
    expect(screen.queryByText('Being checked')).not.toBeInTheDocument()
    expect(screen.getByTestId('list')).toHaveAttribute(
      'data-hide-empty',
      'false'
    )
  })

  it('tells the menu which posts are being checked, once it has read them', () => {
    const page = (heldPosts?: HeldPost[]) => (
      <DraftsPage
        host="llun.test"
        profile={profile}
        currentTime={NOW}
        heldPosts={heldPosts}
      />
    )
    // The offline shell has not read them and must not clear the count.
    const { rerender } = render(page())
    expect(setHeldPostIds).not.toHaveBeenCalled()

    // A decided post has nothing left to wait for.
    rerender(
      page([
        heldPost({}),
        heldPost({ id: 'held-2', state: 'waiting' }),
        heldPost({ id: 'held-3', state: 'failed' }),
        heldPost({ id: 'held-4', state: 'upheld' })
      ])
    )
    expect(setHeldPostIds).toHaveBeenLastCalledWith([
      'held-1',
      'held-2',
      'held-3'
    ])
    rerender(page([]))
    expect(setHeldPostIds).toHaveBeenLastCalledWith([])
  })

  it('lists the posts a check kept back above the drafts', () => {
    render(
      <DraftsPage
        host="llun.test"
        profile={profile}
        currentTime={NOW}
        heldPosts={[heldPost({}), heldPost({ id: 'held-2' })]}
      />
    )

    const section = screen.getByRole('region', { name: 'Being checked' })
    expect(section).toHaveTextContent('2 posts')
    expect(
      section.compareDocumentPosition(screen.getByTestId('list')) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      screen.getByText(
        'Posts you have not finished, and posts that are not out yet.'
      )
    ).toBeInTheDocument()
    // "No drafts" would be wrong beside them.
    expect(screen.getByTestId('list')).toHaveAttribute(
      'data-hide-empty',
      'true'
    )
  })
})
