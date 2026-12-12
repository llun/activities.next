/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { MAIN_CONTENT_ID, SkipLink } from './skip-link'

describe('SkipLink', () => {
  it('jumps to the main landmark id every shell uses', () => {
    render(<SkipLink />)
    expect(
      screen.getByRole('link', { name: 'Skip to content' })
    ).toHaveAttribute('href', `#${MAIN_CONTENT_ID}`)
  })
})
