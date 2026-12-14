'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'

import {
  REPORT_CATEGORY_LABELS,
  reportHandle
} from '@/app/(timeline)/admin/reports/reportLabels'
import { getAdminReports } from '@/lib/client'
import { ADMIN_ICONS } from '@/lib/components/admin/adminIcons'
import {
  PHONE_DETAIL_CLASS,
  SECONDARY_COLUMN_CLASS
} from '@/lib/components/admin/adminTable'
import { FormattedTime } from '@/lib/components/formatted-time'
import { RefreshButton } from '@/lib/components/refresh-button'
import { Alert } from '@/lib/components/surface/Alert'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { Frame } from '@/lib/components/surface/Frame'
import { SegmentedControl } from '@/lib/components/surface/SegmentedControl'
import { SkeletonRows } from '@/lib/components/surface/Skeleton'
import {
  TABLE_CELL_CLASS,
  TABLE_FIGURE_CELL_CLASS,
  TABLE_HEAD_ROW_CLASS,
  TableFrame
} from '@/lib/components/surface/TableFrame'
import { Badge } from '@/lib/components/ui/badge'
import { Label } from '@/lib/components/ui/label'
import { Select } from '@/lib/components/ui/select'
import type { AdminReport } from '@/lib/types/mastodon/admin/report'

const HEAD_CELL_CLASS = 'px-3 py-2.5 font-medium'

const TABS = [
  { value: 'open', label: 'Unresolved' },
  { value: 'resolved', label: 'Resolved' }
]

const DomainChip = ({
  domain,
  wrap = 'anywhere'
}: {
  domain: string | null
  /** `nowrap` keeps the chip on one line (the table scrolls instead). */
  wrap?: 'anywhere' | 'nowrap'
}) =>
  domain ? (
    <Badge
      tone="primary"
      className={
        wrap === 'nowrap'
          ? 'whitespace-nowrap'
          : 'max-w-full wrap-anywhere whitespace-normal'
      }
    >
      {domain}
    </Badge>
  ) : (
    <span className="text-muted-foreground">—</span>
  )

const statusCount = (report: AdminReport) =>
  report.statuses.length > 0 ? (
    <span className="text-muted-foreground">
      {' '}
      · {report.statuses.length}{' '}
      {report.statuses.length === 1 ? 'post' : 'posts'}
    </span>
  ) : null

const formatCreated = (value: string | undefined) => {
  const time = value ? Date.parse(value) : NaN
  return Number.isNaN(time) ? '—' : <FormattedTime value={time} />
}

interface Props {
  /** Every domain this server serves; the filter and column need more than one. */
  servedDomains?: string[]
  /** The `domain` query parameter, already checked against the served domains. */
  domain?: string | null
}

export const AdminReportsList = ({
  servedDomains = [],
  domain: domainProp = null
}: Props) => {
  const router = useRouter()
  const pathname = usePathname()
  const multiDomain = servedDomains.length > 1
  const [resolved, setResolved] = useState(false)
  const [reports, setReports] = useState<AdminReport[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // The select follows the choice at once; the URL (and `domainProp`) catches
  // up after the navigation.
  const [domain, setDomain] = useState(domainProp)
  useEffect(() => setDomain(domainProp), [domainProp])
  // Only the latest request may write the list: switching quickly must not let
  // a slow earlier answer replace the newer one.
  const requestId = useRef(0)

  const load = useCallback(async () => {
    const id = ++requestId.current
    setLoading(true)
    try {
      const result = await getAdminReports(resolved, domain)
      if (id !== requestId.current) return
      setReports(result)
      setError(null)
    } catch (err) {
      if (id !== requestId.current) return
      setError(err instanceof Error ? err.message : 'Failed to load reports')
    } finally {
      if (id === requestId.current) setLoading(false)
    }
  }, [resolved, domain])

  useEffect(() => {
    load()
  }, [load])

  return (
    <div className="space-y-4">
      {/* On a phone the status tabs and Refresh share the first row and the
          Domain select takes a row of its own; from `sm` up all three sit on
          one row with Refresh at the end. */}
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedControl
          aria-label="Report status"
          size="sm"
          items={TABS}
          value={resolved ? 'resolved' : 'open'}
          onValueChange={(value) => setResolved(value === 'resolved')}
        />
        <RefreshButton
          accessibleName="Refresh reports"
          refreshing={loading}
          onRefresh={() => void load()}
          className="ml-auto sm:order-last"
        />
        {multiDomain ? (
          <div className="flex min-w-0 items-center gap-2 max-sm:w-full">
            <Label htmlFor="reports-domain" className="text-muted-foreground">
              Domain
            </Label>
            <Select
              id="reports-domain"
              className="w-auto max-w-full min-w-0 max-sm:flex-1"
              value={domain ?? ''}
              onChange={(event) => {
                const next = event.target.value
                setDomain(next || null)
                router.replace(
                  next
                    ? `${pathname}?domain=${encodeURIComponent(next)}`
                    : pathname,
                  { scroll: false }
                )
              }}
            >
              <option value="">All domains</option>
              {servedDomains.map((served) => (
                <option key={served} value={served}>
                  {served}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
      </div>

      {loading ? (
        <Frame className="p-4">
          <SkeletonRows rows={4} rowClassName="h-10" label="Loading reports" />
        </Frame>
      ) : error ? (
        <Alert title={error} onRetry={() => void load()} />
      ) : reports.length === 0 ? (
        <EmptyState
          icon={ADMIN_ICONS.reports}
          title={`No ${resolved ? 'resolved' : 'open'} reports`}
        >
          {resolved
            ? 'Reports you resolve are kept here.'
            : 'Reports from people on this server and others show up here.'}
        </EmptyState>
      ) : (
        <TableFrame
          aria-label="Reports"
          tableClassName={multiDomain ? 'sm:min-w-[46rem]' : 'sm:min-w-[40rem]'}
        >
          <thead>
            <tr className={TABLE_HEAD_ROW_CLASS}>
              <th scope="col" className={HEAD_CELL_CLASS}>
                Reporter
              </th>
              <th
                scope="col"
                className={`${HEAD_CELL_CLASS} ${SECONDARY_COLUMN_CLASS}`}
              >
                Target
              </th>
              {multiDomain ? (
                <th
                  scope="col"
                  className={`${HEAD_CELL_CLASS} ${SECONDARY_COLUMN_CLASS}`}
                >
                  Domain
                </th>
              ) : null}
              <th
                scope="col"
                className={`${HEAD_CELL_CLASS} ${SECONDARY_COLUMN_CLASS}`}
              >
                Category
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
                Created
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {reports.map((report) => (
              <tr key={report.id} className="hover:bg-muted/60">
                <td className={`${TABLE_CELL_CLASS} sm:max-w-48`}>
                  <Link
                    href={`/admin/reports/${report.id}`}
                    className="block truncate font-medium hover:underline"
                  >
                    {reportHandle(report.account)}
                  </Link>
                  <div className={PHONE_DETAIL_CLASS}>
                    <span className="min-w-0 wrap-anywhere">
                      Reported {reportHandle(report.target_account)}
                    </span>
                    <span>
                      <span>{REPORT_CATEGORY_LABELS[report.category]}</span>
                      {statusCount(report)}
                    </span>
                    <Badge tone={report.action_taken ? 'gray' : 'primary'}>
                      {report.action_taken ? 'Resolved' : 'Open'}
                    </Badge>
                    {multiDomain && report.domain ? (
                      <DomainChip domain={report.domain} />
                    ) : null}
                    <span>{formatCreated(report.created_at)}</span>
                  </div>
                </td>
                <td
                  className={`${TABLE_CELL_CLASS} ${SECONDARY_COLUMN_CLASS} max-w-48 truncate`}
                >
                  {reportHandle(report.target_account)}
                </td>
                {multiDomain ? (
                  <td
                    className={`${TABLE_CELL_CLASS} ${SECONDARY_COLUMN_CLASS}`}
                  >
                    <DomainChip domain={report.domain} wrap="nowrap" />
                  </td>
                ) : null}
                <td className={`${TABLE_CELL_CLASS} ${SECONDARY_COLUMN_CLASS}`}>
                  <span>{REPORT_CATEGORY_LABELS[report.category]}</span>
                  {statusCount(report)}
                </td>
                <td className={`${TABLE_CELL_CLASS} ${SECONDARY_COLUMN_CLASS}`}>
                  <Badge tone={report.action_taken ? 'gray' : 'primary'}>
                    {report.action_taken ? 'Resolved' : 'Open'}
                  </Badge>
                </td>
                <td
                  className={`${TABLE_FIGURE_CELL_CLASS} ${SECONDARY_COLUMN_CLASS} text-muted-foreground`}
                >
                  {formatCreated(report.created_at)}
                </td>
              </tr>
            ))}
          </tbody>
        </TableFrame>
      )}
    </div>
  )
}
