import { redirect } from 'next/navigation'

import { BackLink } from '@/lib/components/back-link'
import { PageHeader } from '@/lib/components/page-header'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getReportedHeldPostId } from '@/lib/services/contentChecks/heldPostReports'
import { serializeHeldPost } from '@/lib/services/contentChecks/serializeHeldPosts'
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
  // A report the server filed about a post that a check kept back.
  const heldPostId = report
    ? await getReportedHeldPostId(database, report)
    : null
  const heldPost = heldPostId
    ? await database.getHeldPost({ id: heldPostId })
    : null

  return (
    <div className="space-y-6">
      <BackLink href="/admin/reports" accessibleName="Back to reports list" />
      <PageHeader title="Report" />
      <AdminReportDetail
        reportId={id}
        targetAccountHref={targetAccountHref}
        heldPost={
          heldPost && heldPost.actorId === report?.targetActorId
            ? await serializeHeldPost(database, heldPost)
            : null
        }
        isHeldPostGone={heldPostId !== null && !heldPost}
      />
    </div>
  )
}

export default Page
