import { Metadata } from 'next'

import { getAuthLogoSrc } from '@/app/(nosidebar)/getAuthLogoSrc'
import { OfflineAppShell } from '@/lib/components/offline/OfflineAppShell'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Timeline'
}

export default async function AppPage() {
  return <OfflineAppShell logoSrc={await getAuthLogoSrc()} />
}
