/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen, within } from '@testing-library/react'

import Page from './page'

const getReportById = vi.fn()
const getAdminAccountRecords = vi.fn()

vi.mock('@/lib/database', () => ({
  getDatabase: vi.fn(() => ({ getReportById, getAdminAccountRecords }))
}))

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi.fn().mockResolvedValue({
    user: { email: 'admin@llun.test' }
  })
}))

vi.mock('@/lib/utils/getAdminFromSession', () => ({
  getAdminFromSession: vi.fn().mockResolvedValue({
    id: 'admin',
    email: 'admin@llun.test'
  })
}))

vi.mock('next/navigation', () => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`Unexpected redirect to ${path}`)
  })
}))

vi.mock('./AdminReportDetail', () => ({
  AdminReportDetail: ({
    reportId,
    targetAccountHref
  }: {
    reportId: string
    targetAccountHref?: string
  }) => (
    <div data-testid="report-detail" data-target={targetAccountHref ?? ''}>
      {reportId}
    </div>
  )
}))

describe('/admin/reports/[id]', () => {
  beforeEach(() => {
    getReportById.mockResolvedValue(null)
    getAdminAccountRecords.mockResolvedValue([])
  })

  it('links a local reported profile to its account page', async () => {
    getReportById.mockResolvedValue({ targetActorId: 'https://x/users/t' })
    getAdminAccountRecords.mockResolvedValue([
      { actor: { id: 'https://x/users/t' }, account: { id: 'acct 1' } }
    ])

    render(await Page({ params: Promise.resolve({ id: 'report-1' }) }))

    expect(getAdminAccountRecords).toHaveBeenCalledWith({
      actorIds: ['https://x/users/t']
    })
    expect(screen.getByTestId('report-detail')).toHaveAttribute(
      'data-target',
      '/admin/accounts/acct%201'
    )
  })

  it('has no account page for a remote reported profile', async () => {
    getReportById.mockResolvedValue({ targetActorId: 'https://r/users/t' })
    getAdminAccountRecords.mockResolvedValue([
      { actor: { id: 'https://r/users/t' }, account: null }
    ])

    render(await Page({ params: Promise.resolve({ id: 'report-1' }) }))

    expect(screen.getByTestId('report-detail')).toHaveAttribute(
      'data-target',
      ''
    )
  })

  it('puts a "Back" to the reports list above the Report heading', async () => {
    render(await Page({ params: Promise.resolve({ id: 'report-1' }) }))

    const back = screen.getByRole('link', { name: 'Back to reports list' })
    expect(back).toHaveAttribute('href', '/admin/reports')
    expect(within(back).getByText('Back')).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { level: 1, name: 'Report' })
    ).not.toContainElement(back)
    expect(screen.getByTestId('report-detail')).toHaveTextContent('report-1')
  })
})
