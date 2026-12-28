import { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { FC } from 'react'

import { getPublicMapProvider } from '@/lib/config/mapProvider'
import { getVisitedBrandAssetSrc } from '@/lib/services/domains/visitedHost'
import { signInHref, signUpHref } from '@/lib/utils/signInHref'

import { SharedRoutePage } from './SharedRoutePage'
import { loadSharedRoute } from './loadSharedRoute'
import {
  UNRESOLVED_SHARED_ROUTE_METADATA,
  buildSharedRouteMetadata
} from './sharedRouteMetadata'

export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ token: string }>
}

export const generateMetadata = async ({
  params
}: PageProps): Promise<Metadata> => {
  const { token } = await params
  const data = await loadSharedRoute(token)
  if (!data) return UNRESOLVED_SHARED_ROUTE_METADATA
  return buildSharedRouteMetadata({ view: data.view, siteName: data.siteName })
}

const Page: FC<PageProps> = async ({ params }) => {
  const { token } = await params

  const data = await loadSharedRoute(token)
  if (!data) notFound()

  return (
    <SharedRoutePage
      view={data.view}
      mapProvider={getPublicMapProvider()}
      signupOpen={data.signupOpen}
      // Sign in comes back to this shared page.
      signinUrl={signInHref(`/u/routes/${encodeURIComponent(token)}`)}
      signupUrl={signUpHref(`/u/routes/${encodeURIComponent(token)}`)}
      domainName={data.domainName}
      logoSrc={await getVisitedBrandAssetSrc('/logo-nav.png')}
    />
  )
}

export default Page
