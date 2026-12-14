/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'

import { DeleteActorSection } from './DeleteActorSection'

vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({ refresh: vi.fn() }))
}))

vi.mock('@/lib/client', () => ({
  deleteActor: vi.fn()
}))

const renderSection = (
  props: Partial<Parameters<typeof DeleteActorSection>[0]> = {}
) =>
  render(
    <DeleteActorSection
      actorId="actor-2"
      actorUsername="bob"
      actorDomain="llun.test"
      isDefaultActor={false}
      isOnlyActor={false}
      deletionStatus={null}
      {...props}
    />
  )

describe('DeleteActorSection', () => {
  it('offers Delete profile, which opens the confirmation dialog', async () => {
    renderSection()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Delete profile' }))

    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('@bob@llun.test')
  })

  it('is a standing row on the page, not an announced alert', () => {
    renderSection()

    expect(screen.getByText('Delete this profile')).toBeVisible()
    expect(
      screen.getByText('Delete this profile').closest('[data-slot=frame]')
    ).toBeNull()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it.each([
    [
      'the default profile',
      { isDefaultActor: true },
      'This is your default profile',
      'Choose another default'
    ],
    [
      'the only profile',
      { isOnlyActor: true },
      'This is your only profile',
      'Add a profile'
    ],
    [
      'the only profile, also the default',
      { isOnlyActor: true, isDefaultActor: true },
      'This is your only profile',
      'Add a profile'
    ]
  ])(
    'says why %s cannot be deleted and where to fix it, without a button',
    (_name, props, title, link) => {
      renderSection(props)

      expect(screen.getByText(title)).toBeInTheDocument()
      expect(screen.getByRole('link', { name: link })).toHaveAttribute(
        'href',
        '/account/profiles'
      )
      expect(
        screen.queryByRole('button', { name: 'Delete profile' })
      ).not.toBeInTheDocument()
    }
  )

  it.each([
    ['deleting', 'This profile is being deleted…'],
    ['scheduled', 'This profile is scheduled for deletion.']
  ])('shows the %s state without offering the button', (status, copy) => {
    renderSection({ deletionStatus: status })

    expect(screen.getByText('Deletion in progress')).toBeInTheDocument()
    expect(screen.getByText(copy)).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Delete profile' })
    ).not.toBeInTheDocument()
  })

  it('keeps the default-actor rule ahead of an in-progress deletion', () => {
    renderSection({ isDefaultActor: true, deletionStatus: 'scheduled' })

    expect(screen.getByText('This is your default profile')).toBeVisible()
    expect(screen.queryByText('Deletion in progress')).not.toBeInTheDocument()
  })
})
