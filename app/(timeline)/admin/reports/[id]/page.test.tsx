/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen, within } from '@testing-library/react'

import Page from './page'

const getReportById = vi.fn()
const getAdminAccountRecords = vi.fn()
const getHeldPost = vi.fn()
const server = 'https://x/users/server'

vi.mock('@/lib/database', () => ({
  getDatabase: vi.fn(() => ({
    getReportById,
    getAdminAccountRecords,
    getHeldPost,
    getFederationSigningActor: async () => ({ id: server })
  }))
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

vi.mock('@/lib/services/contentChecks/serializeHeldPosts', () => ({
  serializeHeldPost: async (_: unknown, { id }: { id: string }) => ({ id })
}))

vi.mock('./AdminReportDetail', () => ({
  AdminReportDetail: ({
    reportId,
    targetAccountHref,
    heldPost,
    isHeldPostGone
  }: {
    reportId: string
    targetAccountHref?: string
    heldPost?: { id: string } | null
    isHeldPostGone?: boolean
  }) => (
    <div
      data-testid="report-detail"
      data-target={targetAccountHref ?? ''}
      data-held-post={isHeldPostGone ? 'gone' : (heldPost?.id ?? '')}
    >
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
    getReportById.mockResolvedValue({
      comment: '',
      targetActorId: 'https://x/users/t'
    })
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
    getReportById.mockResolvedValue({
      comment: '',
      targetActorId: 'https://r/users/t'
    })
    getAdminAccountRecords.mockResolvedValue([
      { actor: { id: 'https://r/users/t' }, account: null }
    ])

    render(await Page({ params: Promise.resolve({ id: 'report-1' }) }))

    expect(screen.getByTestId('report-detail')).toHaveAttribute(
      'data-target',
      ''
    )
  })

  it('shows the kept-back post a report names, when it is by the reported profile', async () => {
    const id = '0b1ce2f4-9a1d-4a7e-8a52-2f8f2f6f3c11'
    const target = 'https://x/users/t'
    getReportById.mockResolvedValue({
      actorId: server,
      comment: `A post is kept back. Held post: ${id}`,
      targetActorId: target
    })
    const shown = async () => {
      const view = render(
        await Page({ params: Promise.resolve({ id: 'report-1' }) })
      )
      const value = screen.getByTestId('report-detail').dataset.heldPost
      view.unmount()
      return value
    }

    getHeldPost.mockResolvedValue({ id, actorId: target })
    await expect(shown()).resolves.toBe(id)
    getHeldPost.mockResolvedValue({ id, actorId: 'https://x/users/other' })
    await expect(shown()).resolves.toBe('')
    getHeldPost.mockResolvedValue(null)
    await expect(shown()).resolves.toBe('gone')
    getReportById.mockResolvedValue({
      actorId: server,
      comment: 'spam',
      targetActorId: target
    })
    await expect(shown()).resolves.toBe('')
    // The same words, but by a member.
    getReportById.mockResolvedValue({
      actorId: 'https://x/users/member',
      comment: `Held post: ${id}`,
      targetActorId: target
    })
    await expect(shown()).resolves.toBe('')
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
