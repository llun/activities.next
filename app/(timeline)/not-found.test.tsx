/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import NotFound from './not-found'

vi.mock('@/lib/database', () => ({
  getDatabase: vi.fn(() => ({}))
}))

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi.fn(async () => null)
}))

vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: vi.fn()
}))

vi.mock('@/lib/components/error-page', () => ({
  ErrorPage: ({ code }: { code: string }) => <p>Error {code}</p>,
  BackToHomeButton: () => null
}))

const mockGetActorFromSession = vi.mocked(getActorFromSession)

describe('(timeline) not-found', () => {
  // Signed in, the page renders inside the app shell's <main>.
  it('adds no main of its own for a signed-in viewer', async () => {
    mockGetActorFromSession.mockResolvedValue({ id: 'actor-1' } as never)

    const { container } = render(await NotFound())

    expect(screen.getByText('Error 404')).toBeInTheDocument()
    expect(container.querySelector('main')).toBeNull()
  })

  // Signed out, the group layout draws no chrome around it.
  it('is the page main for a signed-out visitor', async () => {
    mockGetActorFromSession.mockResolvedValue(null)

    render(await NotFound())

    expect(screen.getByRole('main')).toHaveTextContent('Error 404')
  })
})
