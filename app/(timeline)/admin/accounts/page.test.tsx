/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen, within } from '@testing-library/react'

import Page from './page'

const getAllAccounts = vi.fn()
const mockDatabase = { getAllAccounts }

vi.mock('@/lib/database', () => ({
  getDatabase: vi.fn(() => mockDatabase)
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

const account = (overrides: Record<string, unknown>) => ({
  id: 'acct-1',
  email: 'user@llun.test',
  name: 'User',
  role: null,
  createdAt: 1_700_000_000_000,
  approvedAt: 1_700_000_000_000,
  disabledAt: null,
  suspended: false,
  firstProfile: null,
  ...overrides
})

const renderPage = async (
  searchParams: Record<string, string | string[]> = {}
) => render(await Page({ searchParams: Promise.resolve(searchParams) }))

describe('/admin/accounts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('offers the accounts on a plan once there are some', async () => {
    getAllAccounts.mockResolvedValue({ accounts: [], total: 0 })
    const { unmount } = await renderPage()
    expect(screen.queryByRole('option', { name: 'On a plan' })).toBeNull()
    unmount()

    getAllAccounts.mockImplementation(async ({ status }) => ({
      accounts: [],
      total: status === 'on_plan' ? 1 : 0
    }))
    const { unmount: leave } = await renderPage()
    expect(screen.getByRole('option', { name: 'On a plan' })).toBeVisible()
    leave()

    await renderPage({ status: 'on_plan' })
    expect(getAllAccounts).toHaveBeenCalledWith({
      limit: 20,
      offset: 0,
      status: 'on_plan'
    })
  })

  it('lists accounts in a table of account, email, role, status and joined', async () => {
    getAllAccounts.mockResolvedValue({
      accounts: [
        account({
          id: 'a1',
          email: 'boss@llun.test',
          name: 'Boss',
          role: 'admin'
        }),
        account({ id: 'a2', email: 'user@llun.test', name: 'User' })
      ],
      total: 2
    })

    await renderPage()

    const table = screen.getByRole('table', { name: 'Accounts' })
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((header) => header.textContent)
    ).toEqual(['Account', 'Email', 'Role', 'Status', 'Joined'])
    const [, admin, member] = within(table).getAllByRole('row')
    expect(within(admin).getByRole('link', { name: 'Boss' })).toHaveAttribute(
      'href',
      '/admin/accounts/a1'
    )
    // Each value is a cell of its own column (the phone folds them into a
    // second line under the account, which is hidden from `sm`).
    const adminCells = within(admin).getAllByRole('cell')
    expect(adminCells[1]).toHaveTextContent('boss@llun.test')
    expect(adminCells[2]).toHaveTextContent('Admin')
    const memberCells = within(member).getAllByRole('cell')
    expect(memberCells[1]).toHaveTextContent('user@llun.test')
    expect(memberCells[2]).toHaveTextContent('Member')
    expect(memberCells[3]).toHaveTextContent('Active')
  })

  it('names each state an account is in', async () => {
    getAllAccounts.mockResolvedValue({
      accounts: [
        account({
          id: 'a1',
          approvedAt: null,
          disabledAt: 1,
          suspended: true
        })
      ],
      total: 1
    })

    await renderPage()

    const [, row] = screen.getAllByRole('row')
    const status = within(row).getAllByRole('cell')[3]
    for (const label of ['Pending', 'Disabled', 'Suspended']) {
      expect(within(status).getByText(label)).toBeInTheDocument()
    }
    expect(status).not.toHaveTextContent('Active')
  })

  it('marks an admin account and leaves a regular one unmarked', async () => {
    getAllAccounts.mockResolvedValue({
      accounts: [
        account({ id: 'a1', name: 'Boss', role: 'admin' }),
        account({ id: 'a2', role: null })
      ],
      total: 2
    })

    await renderPage()

    const [, admin, member] = screen.getAllByRole('row')
    expect(within(admin).getAllByRole('cell')[2]).toHaveTextContent('Admin')
    expect(within(member).getAllByRole('cell')[2]).toHaveTextContent('Member')
    expect(within(member).queryByText('Admin')).not.toBeInTheDocument()
  })

  it('names a row with no name by its handle, with a muted "No name"', async () => {
    getAllAccounts.mockResolvedValue({
      accounts: [
        account({
          id: 'a3',
          name: '',
          email: 'anon@llun.test',
          firstProfile: { username: 'anon', domain: 'llun.test', name: null }
        })
      ],
      total: 1
    })

    await renderPage()

    expect(
      screen.getByRole('link', { name: '@anon@llun.test' })
    ).toHaveAttribute('href', '/admin/accounts/a3')
    expect(screen.getByText('No name')).toBeInTheDocument()
    // Once in the Email column and once in the phone line, which are never
    // shown together.
    expect(screen.getAllByText('anon@llun.test')).toHaveLength(2)
  })

  it('names an account by its profile when the account has no name', async () => {
    getAllAccounts.mockResolvedValue({
      accounts: [
        account({
          id: 'a4',
          name: null,
          firstProfile: { username: 'p', domain: 'llun.test', name: 'Pat' }
        })
      ],
      total: 1
    })

    await renderPage()

    expect(screen.getByRole('link', { name: 'Pat' })).toBeInTheDocument()
  })

  it('offers the first page, search and status kept, on a page past the end', async () => {
    getAllAccounts.mockResolvedValue({ accounts: [], total: 45 })

    await renderPage({ q: 'pat', status: 'pending', page: '9' })

    expect(screen.getByText('This page is past the end')).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Go to the first page' })
    ).toHaveAttribute('href', '/admin/accounts?q=pat&status=pending')
  })

  it('reads the first of a repeated parameter', async () => {
    getAllAccounts.mockResolvedValue({ accounts: [], total: 0 })

    await renderPage({ q: ['pat', 'lee'], status: ['pending', 'active'] })

    expect(getAllAccounts).toHaveBeenCalledWith({
      limit: 20,
      offset: 0,
      query: 'pat',
      status: 'pending'
    })
  })

  it('searches and filters on the server, keeping both while paging', async () => {
    getAllAccounts.mockResolvedValue({
      accounts: [account({ id: 'a21' })],
      total: 45
    })

    await renderPage({ q: '  pat ', status: 'suspended', page: '2' })

    expect(getAllAccounts).toHaveBeenCalledWith({
      limit: 20,
      offset: 20,
      query: 'pat',
      status: 'suspended'
    })
    const search = screen.getByRole('search', { name: 'Accounts' })
    expect(
      within(search).getByRole('searchbox', {
        name: 'Search by email, name or handle'
      })
    ).toHaveValue('pat')
    expect(
      within(search).getByRole('combobox', { name: 'Status' })
    ).toHaveValue('suspended')
    expect(screen.getByText('45 accounts found.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Previous/ })).toHaveAttribute(
      'href',
      '/admin/accounts?q=pat&status=suspended'
    )
    expect(screen.getByRole('link', { name: /Next/ })).toHaveAttribute(
      'href',
      '/admin/accounts?q=pat&status=suspended&page=3'
    )
  })

  it('ignores a status it does not know', async () => {
    getAllAccounts.mockResolvedValue({ accounts: [], total: 0 })

    await renderPage({ status: 'banned' })

    expect(getAllAccounts).toHaveBeenCalledWith({ limit: 20, offset: 0 })
  })

  it('says when nothing matches and offers the whole list, with no pagination', async () => {
    getAllAccounts.mockResolvedValue({ accounts: [], total: 0 })

    await renderPage({ q: 'nobody' })

    expect(screen.getByText('No matching accounts')).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Show all accounts' })
    ).toHaveAttribute('href', '/admin/accounts')
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
  })

  it('says so when there are no accounts', async () => {
    getAllAccounts.mockResolvedValue({ accounts: [], total: 0 })

    await renderPage()

    expect(screen.getByText('No accounts found')).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  it('pages through the accounts under the table', async () => {
    getAllAccounts.mockResolvedValue({
      accounts: [account({ id: 'a21' })],
      total: 45
    })

    await renderPage({ page: '2' })

    expect(getAllAccounts).toHaveBeenCalledWith({ limit: 20, offset: 20 })
    expect(screen.getByText('Page 2 of 3')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Previous/ })).toHaveAttribute(
      'href',
      '/admin/accounts'
    )
    expect(screen.getByRole('link', { name: /Next/ })).toHaveAttribute(
      'href',
      '/admin/accounts?page=3'
    )
  })

  it('keeps the offset of a huge page number in the safe-integer range', async () => {
    getAllAccounts.mockResolvedValue({ accounts: [], total: 0 })

    await renderPage({ page: '100000000000000000000' })

    // 1e21 as a bound parameter makes SQLite and PostgreSQL throw.
    expect(getAllAccounts).toHaveBeenCalledWith({
      limit: 20,
      offset: Number.MAX_SAFE_INTEGER
    })
  })

  it('has no Next link on the last page', async () => {
    getAllAccounts.mockResolvedValue({
      accounts: [account({ id: 'a41' })],
      total: 41
    })

    await renderPage({ page: '3' })

    expect(screen.queryByRole('link', { name: /Next/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Next/ })).toBeDisabled()
  })
})
