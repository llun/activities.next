/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'

import { FITNESS_ACTIVITY_SEARCH_ID } from './FitnessActivitySearch'
import { FitnessOverviewActions } from './FitnessOverviewActions'

describe('FitnessOverviewActions', () => {
  it('links Upload activity to the import on Files', () => {
    render(<FitnessOverviewActions canSearch={false} />)

    expect(
      screen.getByRole('link', { name: 'Upload activity' })
    ).toHaveAttribute('href', '/fitness/files')
    expect(
      screen.queryByRole('button', { name: 'Search' })
    ).not.toBeInTheDocument()
  })

  it('jumps to the activity search field', () => {
    render(
      <>
        <FitnessOverviewActions canSearch />
        <input id={FITNESS_ACTIVITY_SEARCH_ID} aria-label="Search activities" />
      </>
    )

    const field = screen.getByLabelText('Search activities')
    const scrollIntoView = vi.fn()
    field.scrollIntoView = scrollIntoView

    fireEvent.click(screen.getByRole('button', { name: 'Search' }))

    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' })
    expect(field).toHaveFocus()
  })
})
