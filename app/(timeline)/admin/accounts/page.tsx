import { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'

import { Pagination } from '@/lib/components/admin/Pagination'
import { ADMIN_ICONS } from '@/lib/components/admin/adminIcons'
import {
  PHONE_DETAIL_CLASS,
  SECONDARY_COLUMN_CLASS
} from '@/lib/components/admin/adminTable'
import { FormattedTime } from '@/lib/components/formatted-time'
import { PageHeader } from '@/lib/components/page-header'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import {
  TABLE_CELL_CLASS,
  TABLE_FIGURE_CELL_CLASS,
  TABLE_HEAD_ROW_CLASS,
  TableFrame
} from '@/lib/components/surface/TableFrame'
import { Badge } from '@/lib/components/ui/badge'
import { Button } from '@/lib/components/ui/button'
import { Input } from '@/lib/components/ui/input'
import { Select } from '@/lib/components/ui/select'
import { getDatabase } from '@/lib/database'
import {
  ADMIN_ACCOUNT_STATUSES,
  type AdminAccountListItem,
  type AdminAccountStatus
} from '@/lib/database/domains/admin/types'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getAdminFromSession } from '@/lib/utils/getAdminFromSession'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Accounts'
}

const ITEMS_PER_PAGE = 20

// The longest search the page passes on: an email or a name fits well within.
const MAX_QUERY_LENGTH = 200

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

// A repeated parameter (`?q=a&q=b`) arrives as a list: the first one counts.
const firstParam = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value

const HEAD_CELL_CLASS = 'px-3 py-2.5 font-medium'

const STATUS_LABELS: Record<AdminAccountStatus, string> = {
  active: 'Active',
  pending: 'Pending',
  disabled: 'Disabled',
  suspended: 'Suspended',
  on_plan: 'On a plan'
}

const isAccountStatus = (value?: string): value is AdminAccountStatus =>
  (ADMIN_ACCOUNT_STATUSES as readonly string[]).includes(value ?? '')

// The address of a page of the list, keeping the search and the status.
const listHref = ({
  query,
  status,
  page
}: {
  query: string
  status?: AdminAccountStatus
  page: number
}) => {
  const params = new URLSearchParams()
  if (query) params.set('q', query)
  if (status) params.set('status', status)
  if (page > 1) params.set('page', String(page))
  const search = params.toString()
  return search ? `/admin/accounts?${search}` : '/admin/accounts'
}

// The states an account is in, as the moderation panel names them; an account
// in none of them is active.
const AccountStatus = ({ account }: { account: AdminAccountListItem }) => {
  const badges = [
    account.approvedAt == null ? (
      <Badge key="pending" tone="warning">
        Pending
      </Badge>
    ) : null,
    account.disabledAt != null ? (
      <Badge key="disabled" tone="destructive">
        Disabled
      </Badge>
    ) : null,
    account.suspended ? (
      <Badge key="suspended" tone="destructive">
        Suspended
      </Badge>
    ) : null
  ].filter(Boolean)
  if (badges.length === 0) {
    return <span className="text-muted-foreground">Active</span>
  }
  return <span className="inline-flex flex-wrap gap-1">{badges}</span>
}

const Role = ({ role }: { role?: string | null }) =>
  role === 'admin' ? (
    <Badge tone="primary">Admin</Badge>
  ) : (
    <span className="text-muted-foreground">Member</span>
  )

const Page = async ({ searchParams }: Props) => {
  const database = getDatabase()
  if (!database) throw new Error('Failed to load database')

  const session = await getServerAuthSession()
  const admin = await getAdminFromSession(database, session)
  if (!admin) return redirect('/')

  const params = await searchParams
  const page = Math.max(1, parseInt(firstParam(params.page) ?? '1', 10) || 1)
  const offset = Math.min((page - 1) * ITEMS_PER_PAGE, Number.MAX_SAFE_INTEGER)
  const query = (firstParam(params.q) ?? '').trim().slice(0, MAX_QUERY_LENGTH)
  const statusParam = firstParam(params.status)
  const status = isAccountStatus(statusParam) ? statusParam : undefined
  const filtered = Boolean(query || status)

  const [{ accounts, total }, onPlan] = await Promise.all([
    database.getAllAccounts({
      limit: ITEMS_PER_PAGE,
      offset,
      ...(query ? { query } : null),
      ...(status ? { status } : null)
    }),
    database.getAllAccounts({ limit: 1, offset: 0, status: 'on_plan' })
  ])
  // Offered once somebody is on one, also after a domain stopped selling it.
  const statuses = ADMIN_ACCOUNT_STATUSES.filter(
    (value) => value !== 'on_plan' || onPlan.total > 0 || status === value
  )

  const totalPages = Math.ceil(total / ITEMS_PER_PAGE)
  const count = `${total} account${total !== 1 ? 's' : ''}`

  return (
    <div className="space-y-6">
      <PageHeader
        title="Accounts"
        description={filtered ? `${count} found.` : `${count} registered.`}
      />

      {/* A plain GET form: the list is filtered on the server, and a search
          starts again from the first page. */}
      <form
        role="search"
        aria-label="Accounts"
        action="/admin/accounts"
        className="flex flex-col gap-2 sm:flex-row"
      >
        <Input
          type="search"
          name="q"
          defaultValue={query}
          maxLength={MAX_QUERY_LENGTH}
          aria-label="Search by email, name or handle"
          placeholder="Email, name or handle"
          className="sm:flex-1"
        />
        <Select
          name="status"
          defaultValue={status ?? ''}
          aria-label="Status"
          className="sm:w-40"
        >
          <option value="">All accounts</option>
          {statuses.map((value) => (
            <option key={value} value={value}>
              {STATUS_LABELS[value]}
            </option>
          ))}
        </Select>
        <Button type="submit" variant="outline">
          Search
        </Button>
      </form>

      {accounts.length === 0 ? (
        total > 0 ? (
          // A page past the end (the last rows moved on, then Back).
          <EmptyState
            icon={ADMIN_ICONS.accounts}
            title="This page is past the end"
            action={
              <Button asChild variant="outline" size="sm">
                <Link href={listHref({ query, status, page: 1 })}>
                  Go to the first page
                </Link>
              </Button>
            }
          >
            The list is shorter now.
          </EmptyState>
        ) : filtered ? (
          <EmptyState
            icon={ADMIN_ICONS.accounts}
            title="No matching accounts"
            action={
              <Button asChild variant="outline" size="sm">
                <Link href="/admin/accounts">Show all accounts</Link>
              </Button>
            }
          >
            Try another search or status.
          </EmptyState>
        ) : (
          <EmptyState icon={ADMIN_ICONS.accounts} title="No accounts found">
            Accounts appear here once people sign up.
          </EmptyState>
        )
      ) : (
        <TableFrame aria-label="Accounts" tableClassName="sm:min-w-[40rem]">
          <thead>
            <tr className={TABLE_HEAD_ROW_CLASS}>
              <th scope="col" className={HEAD_CELL_CLASS}>
                Account
              </th>
              <th
                scope="col"
                className={`${HEAD_CELL_CLASS} ${SECONDARY_COLUMN_CLASS}`}
              >
                Email
              </th>
              <th
                scope="col"
                className={`${HEAD_CELL_CLASS} ${SECONDARY_COLUMN_CLASS}`}
              >
                Role
              </th>
              <th
                scope="col"
                className={`${HEAD_CELL_CLASS} ${SECONDARY_COLUMN_CLASS}`}
              >
                Status
              </th>
              <th
                scope="col"
                className={`${HEAD_CELL_CLASS} ${SECONDARY_COLUMN_CLASS}`}
              >
                Joined
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {accounts.map((account) => {
              const profile = account.firstProfile
              const name = account.name || profile?.name
              const handle = profile
                ? `@${profile.username}@${profile.domain}`
                : null
              return (
                <tr key={account.id} className="hover:bg-muted/60">
                  <td className={`${TABLE_CELL_CLASS} sm:max-w-56`}>
                    {/* Named by the account, else by its handle, else its
                        email, so an unnamed account's link is not just "No name". */}
                    <Link
                      href={`/admin/accounts/${account.id}`}
                      className="block truncate font-medium hover:underline"
                    >
                      {name || handle || account.email}
                    </Link>
                    {name && handle ? (
                      <p className="text-muted-foreground truncate text-xs">
                        {handle}
                      </p>
                    ) : null}
                    {name ? null : (
                      <p className="text-muted-foreground text-xs">No name</p>
                    )}
                    <div className={PHONE_DETAIL_CLASS}>
                      <span className="min-w-0 break-all">{account.email}</span>
                      <Role role={account.role} />
                      <AccountStatus account={account} />
                      <span>
                        Joined <FormattedTime value={account.createdAt} />
                      </span>
                    </div>
                  </td>
                  <td
                    className={`${TABLE_CELL_CLASS} ${SECONDARY_COLUMN_CLASS} text-muted-foreground max-w-64 truncate`}
                  >
                    {account.email}
                  </td>
                  <td
                    className={`${TABLE_CELL_CLASS} ${SECONDARY_COLUMN_CLASS}`}
                  >
                    <Role role={account.role} />
                  </td>
                  <td
                    className={`${TABLE_CELL_CLASS} ${SECONDARY_COLUMN_CLASS}`}
                  >
                    <AccountStatus account={account} />
                  </td>
                  <td
                    className={`${TABLE_FIGURE_CELL_CLASS} ${SECONDARY_COLUMN_CLASS} text-muted-foreground`}
                  >
                    <FormattedTime value={account.createdAt} />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </TableFrame>
      )}

      {totalPages > 1 && accounts.length > 0 && (
        <Pagination
          label={`Page ${page} of ${totalPages}`}
          previousHref={
            page > 1 ? listHref({ query, status, page: page - 1 }) : undefined
          }
          nextHref={
            page < totalPages
              ? listHref({ query, status, page: page + 1 })
              : undefined
          }
        />
      )}
    </div>
  )
}

export default Page
