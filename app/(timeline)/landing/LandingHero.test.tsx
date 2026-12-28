/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { LandingHero } from './LandingHero'

describe('LandingHero', () => {
  it('loads the decorative watermark eagerly without high priority, not the header logo', () => {
    const { container } = render(
      <LandingHero logoSrc="/logo.png" serviceName="Activities" hasFitness />
    )
    const images = Array.from(container.querySelectorAll('img'))
    expect(images).toHaveLength(2)

    const watermark = images.find(
      (image) => image.getAttribute('width') === '540'
    )
    expect(watermark).toBeDefined()
    expect(watermark).toHaveAttribute('loading', 'eager')
    expect(watermark).not.toHaveAttribute('fetchpriority')
    expect(watermark).toHaveAttribute('alt', '')
    expect(watermark).toHaveAttribute('aria-hidden', 'true')
    // Multiply keeps the near-white logo from lightening the fill under text.
    expect(watermark).toHaveClass('mix-blend-multiply')
    // `preload` (and the deprecated `priority` it replaces) would emit a <link rel="preload"> as well.
    expect(container.querySelector('link[rel="preload"]')).toBeNull()

    const logo = images.find((image) => image.getAttribute('width') === '44')
    expect(logo).toHaveAttribute('loading', 'lazy')
    expect(logo).not.toHaveAttribute('fetchpriority')
  })

  it.each([true, false])('names Fitness only while it is on (%s)', (on) => {
    render(
      <LandingHero logoSrc="/logo.png" serviceName="Run Club" hasFitness={on} />
    )
    expect(screen.queryAllByText('Fitness')).toHaveLength(on ? 1 : 0)
    expect(screen.getByText('Fediverse')).toBeInTheDocument()
  })

  it.each([
    [true, null, 'Posts and fitness activity, on a server you own.'],
    [false, null, 'Posts and photos, on a server you own.'],
    [true, '', 'Posts and fitness activity.'],
    [false, '', 'Posts and photos.'],
    [false, 'Personal activity pub server with Next.js', 'Posts and photos.'],
    [false, 'A calm place.', 'A calm place.']
  ])(
    'says what is here (Fitness: %s, paid description: %j)',
    (hasFitness, description, line) => {
      render(
        <LandingHero
          logoSrc="/logo.png"
          serviceName="Run Club"
          hasFitness={hasFitness}
          paidDomain={description === null ? null : { description }}
        />
      )
      expect(screen.getByText(line)).toBeInTheDocument()
    }
  )
})
