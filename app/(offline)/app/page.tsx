import { Metadata } from 'next'

import { getAuthLogoSrc } from '@/app/(nosidebar)/getAuthLogoSrc'
import { OfflineAppShell } from '@/lib/components/offline/OfflineAppShell'
import {
  getDomainOwnName,
  getDomainShortName
} from '@/lib/services/domains/domainDisplayName'
import { getVisitedDomainIdentity } from '@/lib/services/domains/domainIdentity'

export const dynamic = 'force-dynamic'

/** The same title as the signed-in home page, which this shell stands in for. */
export const generateMetadata = async (): Promise<Metadata> => ({
  title: { absolute: getDomainShortName(await getVisitedDomainIdentity()) }
})

export default async function AppPage() {
  return (
    <OfflineAppShell
      logoSrc={await getAuthLogoSrc()}
      domainName={getDomainOwnName(await getVisitedDomainIdentity())}
    />
  )
}
