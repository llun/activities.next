'use client'

import { ExternalLink } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useState } from 'react'

import {
  REPORT_CATEGORY_LABELS,
  reportHandle
} from '@/app/(timeline)/admin/reports/reportLabels'
import {
  type ReportCategory,
  assignAdminReportToSelf,
  getAdminReport,
  reopenAdminReport,
  resolveAdminReport,
  unassignAdminReport,
  updateAdminReport
} from '@/lib/client'
import { releaseHeldPost, upholdHeldPost } from '@/lib/client/heldPosts'
import { DetailList } from '@/lib/components/admin/DetailList'
import { FormattedTime } from '@/lib/components/formatted-time'
import { Alert } from '@/lib/components/surface/Alert'
import { FormRow } from '@/lib/components/surface/FormRow'
import { Frame } from '@/lib/components/surface/Frame'
import { FramedList, FramedListItem } from '@/lib/components/surface/FramedList'
import { Section } from '@/lib/components/surface/Section'
import { SectionSkeleton } from '@/lib/components/surface/SectionSkeleton'
import { Badge } from '@/lib/components/ui/badge'
import { Button } from '@/lib/components/ui/button'
import { Select } from '@/lib/components/ui/select'
import type { AdminReport } from '@/lib/types/mastodon/admin/report'
import type { HeldPost } from '@/lib/types/mastodon/heldPost'
import { htmlToPlainText } from '@/lib/utils/text/htmlToPlainText'

import { HeldPostDecision } from './HeldPostDecision'

const CATEGORIES: ReportCategory[] = ['spam', 'legal', 'violation', 'other']

type ReportAccount = AdminReport['account']

// A profile named by its @handle, linking to its profile page.
const ProfileLink = ({ account }: { account: ReportAccount }) => (
  <Link
    href={`/${reportHandle(account)}`}
    prefetch={false}
    className="text-primary-text break-all hover:underline"
  >
    {reportHandle(account)}
  </Link>
)

type ReportStatus = AdminReport['statuses'][number]

// A reported post as a short preview: its words (or its content warning), how
// many attachments it has, when it was posted, and a link to it.
const ReportedPost = ({ status }: { status: ReportStatus }) => {
  const text = htmlToPlainText(status.content ?? '').trim()
  const attachments = status.media_attachments.length
  const href = status.url ?? status.uri
  return (
    <div className="min-w-0 space-y-1">
      {status.spoiler_text ? (
        <p className="text-sm font-medium">CW: {status.spoiler_text}</p>
      ) : null}
      <p className="line-clamp-3 text-sm whitespace-pre-line">
        {text || <span className="text-muted-foreground">No text</span>}
      </p>
      <p className="text-muted-foreground flex flex-wrap items-center gap-x-2 text-xs">
        <FormattedTime value={status.created_at} format="dateTime" />
        {attachments > 0 ? (
          <span>
            {attachments} attachment{attachments === 1 ? '' : 's'}
          </span>
        ) : null}
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          // Its visible words first, then that it leaves the page.
          aria-label="Open post (opens in a new tab)"
          className="text-primary-text inline-flex min-h-6 items-center gap-1 hover:underline"
        >
          Open post
          <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
        </a>
      </p>
    </div>
  )
}

interface Props {
  reportId: string
  /**
   * The account page of the reported profile, when this server hosts it
   * (`/admin/accounts/<id>`); absent for a remote profile.
   */
  targetAccountHref?: string
  /** The kept-back post the report is about. */
  heldPost?: HeldPost | null
  /** The report is about a kept-back post that its author deleted. */
  isHeldPostGone?: boolean
}

export const AdminReportDetail = ({
  reportId,
  targetAccountHref,
  heldPost = null,
  isHeldPostGone = false
}: Props) => {
  const router = useRouter()
  const [report, setReport] = useState<AdminReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setReport(await getAdminReport(reportId))
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load report')
    } finally {
      setLoading(false)
    }
  }, [reportId])

  useEffect(() => {
    load()
  }, [load])

  const run = async (fn: () => Promise<unknown>, refreshLayout = false) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      if (refreshLayout) router.refresh()
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed')
    } finally {
      setBusy(false)
    }
  }

  const retry = () => {
    setLoading(true)
    void load()
  }

  if (loading) {
    return (
      <SectionSkeleton title={false} sections={[5, 3]} label="Loading report" />
    )
  }
  if (!report) {
    return <Alert title={error ?? 'Report unavailable'} onRetry={retry} />
  }

  return (
    <div className="space-y-6">
      <Section title="Details">
        <DetailList
          items={[
            {
              label: 'Reporter',
              value: <ProfileLink account={report.account} />
            },
            {
              label: 'Reported profile',
              value: <ProfileLink account={report.target_account} />
            },
            {
              label: 'Category',
              value: REPORT_CATEGORY_LABELS[report.category]
            },
            {
              label: 'Status',
              value: (
                <Badge tone={report.action_taken ? 'gray' : 'primary'}>
                  {report.action_taken ? 'Resolved' : 'Open'}
                </Badge>
              )
            },
            {
              label: 'Assigned to',
              value: report.assigned_account ? (
                <ProfileLink account={report.assigned_account} />
              ) : (
                'Unassigned'
              )
            },
            ...(report.comment
              ? [
                  {
                    label: 'Comment',
                    value: (
                      <span className="font-normal whitespace-pre-wrap">
                        {report.comment}
                      </span>
                    )
                  }
                ]
              : [])
          ]}
        />
      </Section>

      {report.rules.length > 0 ? (
        <Section title="Broken rules" meta={report.rules.length}>
          <FramedList aria-label="Broken rules">
            {report.rules.map((rule) => (
              <FramedListItem key={rule.id} className="text-sm">
                {rule.text}
              </FramedListItem>
            ))}
          </FramedList>
        </Section>
      ) : null}

      {report.statuses.length > 0 ? (
        <Section title="Reported posts" meta={report.statuses.length}>
          <FramedList aria-label="Reported posts">
            {report.statuses.map((status) => (
              <FramedListItem key={status.id}>
                <ReportedPost status={status} />
              </FramedListItem>
            ))}
          </FramedList>
        </Section>
      ) : null}

      {heldPost ? (
        <Section title="Post kept back">
          <Frame className="space-y-3 p-4">
            <HeldPostDecision
              post={heldPost}
              busy={busy}
              onRelease={() => run(() => releaseHeldPost(heldPost.id), true)}
              onUphold={() => run(() => upholdHeldPost(heldPost.id), true)}
            />
          </Frame>
        </Section>
      ) : isHeldPostGone ? (
        <Section title="Post kept back">
          <Frame className="text-muted-foreground p-4 text-sm">
            The author deleted this post. It was never published.
          </Frame>
        </Section>
      ) : null}

      <Section title="Moderation">
        <Frame form>
          {targetAccountHref ? (
            <FormRow
              label="Reported account"
              hint={`Suspend, silence or disable ${reportHandle(report.target_account)} on their account page.`}
            >
              <Button asChild variant="outline">
                <Link href={targetAccountHref}>Open account</Link>
              </Button>
            </FormRow>
          ) : null}

          <FormRow label="Category" htmlFor="report-category">
            <Select
              id="report-category"
              value={report.category}
              disabled={busy}
              onChange={(event) =>
                run(() =>
                  updateAdminReport({
                    id: reportId,
                    category: event.target.value as ReportCategory
                  })
                )
              }
            >
              {CATEGORIES.map((category) => (
                <option key={category} value={category}>
                  {REPORT_CATEGORY_LABELS[category]}
                </option>
              ))}
            </Select>
          </FormRow>

          <FormRow
            label="Assignment"
            hint={
              report.assigned_account
                ? `Assigned to ${reportHandle(report.assigned_account)}.`
                : 'Nobody is handling this report yet.'
            }
          >
            {report.assigned_account ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => run(() => unassignAdminReport(reportId))}
              >
                Unassign
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => run(() => assignAdminReportToSelf(reportId))}
              >
                Assign to me
              </Button>
            )}
          </FormRow>

          <FormRow
            label="Resolution"
            hint={
              report.action_taken
                ? 'This report is resolved.'
                : 'Resolve it once you have dealt with it.'
            }
          >
            {report.action_taken ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => run(() => reopenAdminReport(reportId), true)}
              >
                Reopen
              </Button>
            ) : (
              <Button
                type="button"
                disabled={busy}
                onClick={() => run(() => resolveAdminReport(reportId), true)}
              >
                Resolve
              </Button>
            )}
          </FormRow>
        </Frame>
      </Section>

      {error ? <Alert title={error} /> : null}
    </div>
  )
}
