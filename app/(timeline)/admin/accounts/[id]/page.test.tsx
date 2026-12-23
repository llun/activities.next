/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen, within } from '@testing-library/react'
import { ReactNode } from 'react'

import Page from './page'

const getAccountWithActors = vi.fn()
const getBillingSubscription = vi.fn()
const mockDatabase = { getAccountWithActors, getBillingSubscription }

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
  }),
  notFound: vi.fn(() => {
    throw new Error('Unexpected notFound')
  })
}))

vi.mock('./ActorModerationPanel', () => ({
  ActorModerationPanel: ({
    username,
    isOwnAccount,
    children
  }: {
    username: string
    isOwnAccount?: boolean
    children: ReactNode
  }) => (
    <div>
      {children}
      <div data-testid="moderation" data-own={String(Boolean(isOwnAccount))}>
        {username}
      </div>
    </div>
  )
}))

const account = (overrides: Record<string, unknown>) => ({
  id: 'acct-1',
  email: 'user@llun.test',
  name: 'User',
  role: null,
  createdAt: 1_700_000_000_000,
  ...overrides
})

const actor = (overrides: Record<string, unknown>) => ({
  id: 'https://llun.test/users/alice',
  username: 'alice',
  domain: 'llun.test',
  name: 'Alice',
  createdAt: 1_700_000_000_000,
  deletionStatus: null,
  ...overrides
})

const renderPage = async () =>
  render(await Page({ params: Promise.resolve({ id: 'acct-1' }) }))

describe('/admin/accounts/[id]', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getBillingSubscription.mockResolvedValue(null)
  })

  it.each([
    [{}, /^Shared domain, paid until 1 Feb 2027/],
    [{ cancelAtPeriodEnd: true }, /^Shared domain, ends on 1 Feb 2027/],
    [{ currentPeriodEnd: null }, /^Shared domain, paid/],
    [{ status: 'past_due' }, /^Shared domain, the last payment failed/],
    [{ status: 'canceled', lapsedAt: Date.UTC(2027, 0, 5) }, /ended on 5 Jan/],
    [
      { status: 'pending', providerSubscriptionId: null },
      /^Shared domain, waiting for the first payment$/
    ],
    [
      { provider: 'manual', providerSubscriptionId: null, plan: 'domain' },
      /^Own domain, given by an admin$/
    ]
  ])('says how the plan of an account stands: %o', async (patch, text) => {
    getAccountWithActors.mockResolvedValue({
      account: account({}),
      actors: []
    })
    getBillingSubscription.mockResolvedValue({
      accountId: 'acct-1',
      plan: 'shared',
      status: 'active',
      provider: 'stripe',
      currentPeriodEnd: Date.UTC(2027, 1, 1),
      cancelAtPeriodEnd: false,
      lapsedAt: null,
      providerSubscriptionId: 'sub_1',
      ...patch
    })

    await renderPage()

    const row = screen.getByText('Plan').parentElement!
    expect(row.lastElementChild).toHaveTextContent(text)
    const link = within(row).queryByRole('link', { name: 'Open in Stripe' })
    if ('providerSubscriptionId' in patch) expect(link).toBeNull()
    else {
      expect(link).toHaveAttribute(
        'href',
        'https://dashboard.stripe.com/subscriptions/sub_1'
      )
    }
  })

  it('says nothing about plans for an account without one', async () => {
    getAccountWithActors.mockResolvedValue({ account: account({}), actors: [] })
    await renderPage()
    expect(screen.queryByText('Plan')).toBeNull()
  })

  it('marks an admin account in the header', async () => {
    getAccountWithActors.mockResolvedValue({
      account: account({ role: 'admin' }),
      actors: []
    })

    await renderPage()

    expect(
      within(screen.getByRole('heading', { level: 1 })).getByText('Admin')
    ).toBeInTheDocument()
  })

  it.each([
    ['admin', 'true'],
    ['acct-1', 'false']
  ])(
    'tells the moderation panel whether account %s is the admin’s own',
    async (accountId, own) => {
      getAccountWithActors.mockResolvedValue({
        account: account({ id: accountId }),
        actors: [actor({})]
      })

      await renderPage()

      expect(screen.getByTestId('moderation')).toHaveAttribute('data-own', own)
    }
  )

  it('leaves a regular account without a header badge', async () => {
    getAccountWithActors.mockResolvedValue({
      account: account({ role: null }),
      actors: []
    })

    await renderPage()

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('User')
    expect(screen.queryByText('Admin', { selector: 'span' })).toBeNull()
  })

  it('puts a "Back" to the accounts list in the first content row', async () => {
    getAccountWithActors.mockResolvedValue({
      account: account({ role: null }),
      actors: []
    })

    await renderPage()

    const back = screen.getByRole('link', { name: 'Back to accounts list' })
    expect(back).toHaveAttribute('href', '/admin/accounts')
    expect(within(back).getByText('Back')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1 })).not.toContainElement(back)
  })

  it('lists the account facts as label and value rows', async () => {
    getAccountWithActors.mockResolvedValue({
      account: account({ role: 'admin', name: '' }),
      actors: []
    })

    await renderPage()

    const details = screen
      .getByRole('heading', { level: 2, name: 'Account details' })
      .closest('section') as HTMLElement
    const terms = within(details)
      .getAllByRole('term')
      .map((term) => term.textContent)
    expect(terms).toEqual(['Email', 'Name', 'Created', 'Role'])
    // No name on file shows a dash, not an empty value.
    expect(within(details).getByText('—')).toBeInTheDocument()
    expect(within(details).getByText('user@llun.test')).toBeInTheDocument()
    // The shared day-first date and 24-hour time, as a mono <time>.
    const created = within(details).getByText('14 Nov 2023, 22:13')
    expect(created.tagName).toBe('TIME')
    expect(created).toHaveAttribute('datetime', '2023-11-14T22:13:20.000Z')
    expect(created).toHaveClass('font-mono', 'tabular-nums')
  })

  it('gives each actor a row with its own moderation panel', async () => {
    getAccountWithActors.mockResolvedValue({
      account: account({}),
      actors: [
        actor({}),
        actor({
          id: 'https://llun.test/users/bob',
          username: 'bob',
          name: '',
          deletionStatus: 'scheduled'
        })
      ]
    })

    await renderPage()

    const list = screen.getByRole('list', { name: 'Profiles' })
    const rows = within(list).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(within(rows[0]).getByText('Alice')).toBeInTheDocument()
    expect(within(rows[0]).getByTestId('moderation')).toHaveTextContent('alice')
    // An actor on its way out shows that instead of its created date.
    expect(within(rows[1]).getByText('scheduled')).toBeInTheDocument()
    expect(
      within(rows[1]).getByText('bob', { selector: 'p' })
    ).toBeInTheDocument()
  })

  it('says so when the account has no actors', async () => {
    getAccountWithActors.mockResolvedValue({
      account: account({}),
      actors: []
    })

    await renderPage()

    expect(screen.getByText('No profiles')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Profiles' })).toBeNull()
  })
})
