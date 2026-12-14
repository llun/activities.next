import { redirect } from 'next/navigation'

import { BackLink } from '@/lib/components/back-link'
import { PageHeader } from '@/lib/components/page-header'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getAdminFromSession } from '@/lib/utils/getAdminFromSession'

import { AdminReportDetail } from './AdminReportDetail'

export const dynamic = 'force-dynamic'

interface Props {
  params: Promise<{ id: string }>
}

const Page = async ({ params }: Props) => {
  const database = getDatabase()
  if (!database) throw new Error('Failed to load database')

  const session = await getServerAuthSession()
  const admin = await getAdminFromSession(database, session)
  if (!admin) return redirect('/')

  const { id } = await params
  // The reported profile's account page, when this server hosts it: the
  // report carries the actor, and only a local profile has an account row.
  const report = await database.getReportById({ reportId: id })
  const [target] = report
    ? await database.getAdminAccountRecords({
        actorIds: [report.targetActorId]
      })
    : []
  const targetAccountHref = target?.account
    ? `/admin/accounts/${encodeURIComponent(target.account.id)}`
    : undefined

  return (
    <div className="space-y-6">
      <BackLink href="/admin/reports" accessibleName="Back to reports list" />
      <PageHeader title="Report" />
      <AdminReportDetail reportId={id} targetAccountHref={targetAccountHref} />
    </div>
  )
}

export default Page
