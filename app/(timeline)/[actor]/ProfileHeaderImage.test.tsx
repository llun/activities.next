/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { ProfileHeaderImage } from './ProfileHeaderImage'

vi.mock('@/lib/components/medias-modal/lazy-medias-modal', () => ({
  MediasModal: () => null
}))

describe('ProfileHeaderImage', () => {
  it('draws the full cover when the profile has a header image', () => {
    const { container } = render(
      <ProfileHeaderImage
        actorId="https://example.com/users/ride"
        imageUrl="https://example.com/header.jpg"
        mediaType="image/jpeg"
      />
    )
    const cover = container.querySelector('[data-cover]')
    expect(cover).toHaveAttribute('data-cover', 'image')
    expect(cover).toHaveClass('h-36', 'md:h-52')
    expect(
      screen.getByRole('button', { name: 'Open profile header image preview' })
    ).toBeInTheDocument()
  })

  it('is a short strip, not a tall grey block, without one', () => {
    const { container } = render(
      <ProfileHeaderImage
        actorId="https://example.com/users/ride"
        imageUrl={null}
        mediaType={null}
      />
    )
    const cover = container.querySelector('[data-cover]')
    expect(cover).toHaveAttribute('data-cover', 'none')
    expect(cover).toHaveClass('h-32', 'md:h-24')
    expect(cover).not.toHaveClass('md:h-52')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})
