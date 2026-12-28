import { Metadata } from 'next'

import { getAuthLogoSrc } from '@/app/(nosidebar)/getAuthLogoSrc'
import { OfflineAppShell } from '@/lib/components/offline/OfflineAppShell'
import { getDomainOwnName } from '@/lib/services/domains/domainDisplayName'
import { getVisitedDomainIdentity } from '@/lib/services/domains/domainIdentity'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Timeline'
}

export default async function AppPage() {
  return (
    <OfflineAppShell
      logoSrc={await getAuthLogoSrc()}
      domainName={getDomainOwnName(await getVisitedDomainIdentity())}
    />
  )
}
