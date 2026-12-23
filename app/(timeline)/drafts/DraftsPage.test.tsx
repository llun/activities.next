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
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

describe('DraftsPage', () => {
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
