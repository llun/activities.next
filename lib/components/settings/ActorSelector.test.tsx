/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'

import { ActorSelector } from './ActorSelector'

const mockReplace = vi.fn()
let mockSearch = ''

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mockReplace }),
  usePathname: () => '/settings/notifications',
  useSearchParams: () => new URLSearchParams(mockSearch)
}))

const actors = [
  { id: 'actor-1', username: 'anna', domain: 'llun.test', name: 'Anna' },
  { id: 'actor-2', username: 'bob', domain: 'llun.test', name: null }
]

describe('ActorSelector', () => {
  beforeEach(() => {
    mockReplace.mockReset()
    mockSearch = ''
  })

  it('renders nothing for an account with a single actor', () => {
    const { container } = render(
      <ActorSelector actors={[actors[0]]} selectedActorId="actor-1" />
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('is the shared Select, labelled "Profile", on the selected actor', () => {
    render(<ActorSelector actors={actors} selectedActorId="actor-2" />)

    const select = screen.getByLabelText('Profile')
    expect(select.tagName).toBe('SELECT')
    expect(select).toHaveAttribute('data-slot', 'select')
    expect(select).toHaveAttribute('id', 'actorSelect')
    expect(select).toHaveValue('actor-2')
    expect(
      screen.getAllByRole('option').map((option) => option.textContent)
    ).toEqual(['@anna@llun.test (Anna)', '@bob@llun.test'])
  })

  it('posts the selected actor through the hidden field only', () => {
    const { container } = render(
      <form>
        <ActorSelector actors={actors} selectedActorId="actor-2" />
      </form>
    )

    // The select navigates on change and has no name of its own: the form
    // submits `actorId` through the hidden input, exactly one field.
    const form = container.querySelector('form') as HTMLFormElement
    expect([...new FormData(form).entries()]).toEqual([['actorId', 'actor-2']])
  })

  it("navigates to the chosen actor's notification settings, id URL-encoded", () => {
    // Real actor ids are URLs, so encodeURIComponent has something to encode.
    const urlActors = actors.map((actor) => ({
      ...actor,
      id: `https://llun.test/users/${actor.username}`
    }))
    render(
      <ActorSelector actors={urlActors} selectedActorId={urlActors[0].id} />
    )

    fireEvent.change(screen.getByLabelText('Profile'), {
      target: { value: 'https://llun.test/users/bob' }
    })

    expect(mockReplace).toHaveBeenCalledWith(
      '/settings/notifications?actorId=https%3A%2F%2Fllun.test%2Fusers%2Fbob',
      { scroll: false }
    )
  })

  it('puts the profile shown back in the address when ?actorId= names another', () => {
    mockSearch = 'actorId=unknown'
    render(<ActorSelector actors={actors} selectedActorId="actor-1" />)

    expect(mockReplace).toHaveBeenCalledWith(
      '/settings/notifications?actorId=actor-1',
      { scroll: false }
    )
  })

  it('leaves the address alone when it already names the profile shown', () => {
    mockSearch = 'actorId=actor-2'
    render(<ActorSelector actors={actors} selectedActorId="actor-2" />)

    expect(mockReplace).not.toHaveBeenCalled()
  })
})
