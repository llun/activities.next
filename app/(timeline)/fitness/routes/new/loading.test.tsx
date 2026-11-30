/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render as baseRender, screen } from '@testing-library/react'
import { ReactElement } from 'react'

import EditRouteLoading from '@/app/(timeline)/fitness/routes/[id]/edit/loading'
import NewRouteLoading from '@/app/(timeline)/fitness/routes/new/loading'
import { PageHeaderSectionProvider } from '@/lib/components/page-header'

const render = (ui: ReactElement) =>
  baseRender(<PageHeaderSectionProvider>{ui}</PageHeaderSectionProvider>)

describe.each([
  ['new route', NewRouteLoading],
  ['edit route', EditRouteLoading]
])('fitness %s loading', (_screen, Loading) => {
  it('draws the Back link and the four totals', () => {
    render(<Loading />)

    expect(
      screen.getByRole('link', { name: 'Back to routes' })
    ).toBeInTheDocument()
    for (const label of [
      'Distance',
      'Elev gain',
      'Elev loss',
      'Est. moving time'
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument()
    }
  })
})
