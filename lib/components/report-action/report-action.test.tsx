/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'

import { createReport } from '@/lib/client'

import { ReportAction } from './report-action'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() })
}))

vi.mock('@/lib/client', () => ({
  createReport: vi.fn(),
  block: vi.fn(),
  mute: vi.fn()
}))

describe('ReportAction', () => {
  const createReportMock = vi.mocked(createReport)

  beforeEach(() => {
    createReportMock.mockReset()
    // The category radio group measures itself; jsdom has no ResizeObserver.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('renders nothing when signed out', () => {
    const { container } = render(
      <ReportAction
        targetActorId="https://example.test/users/target"
        isLoggedIn={false}
      />
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('returns focus to Report after a cancel and after a sent report', async () => {
    createReportMock.mockResolvedValue(true)
    const onReported = vi.fn()
    render(
      <ReportAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        actorName="Maya"
        onReported={onReported}
      />
    )

    const report = screen.getByRole('button', { name: 'Report' })
    report.focus()
    fireEvent.click(report)
    let dialog = await screen.findByRole('dialog', { name: /Report Maya/ })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(report).toHaveFocus())

    fireEvent.click(report)
    dialog = await screen.findByRole('dialog', { name: /Report Maya/ })
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Submit report' })
    )
    await waitFor(() => expect(onReported).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(report).toHaveFocus())
  })
})
