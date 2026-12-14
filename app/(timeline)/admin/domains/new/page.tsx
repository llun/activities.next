import { redirect } from 'next/navigation'

import { AddDomainForm } from '@/lib/components/admin/domains/AddDomainForm'
import { BackLink } from '@/lib/components/back-link'
import { PageHeader } from '@/lib/components/page-header'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getAdminFromSession } from '@/lib/utils/getAdminFromSession'

export const dynamic = 'force-dynamic'

const Page = async () => {
  const database = getDatabase()
  if (!database) throw new Error('Failed to load database')

  const session = await getServerAuthSession()
  const admin = await getAdminFromSession(database, session)
  if (!admin) return redirect('/')

  return (
    <div className="space-y-6">
      <BackLink href="/admin/domains" accessibleName="Back to served domains" />
      <PageHeader
        title="Add domain"
        description="Serve profiles on another domain. Set up DNS, TLS and your proxy for it first."
      />
      <AddDomainForm />
    </div>
  )
}

export default Page
