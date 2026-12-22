import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { FC } from 'react'

import { AuthCard } from '@/app/(nosidebar)/AuthCard'
import { getDatabase } from '@/lib/database'
import { ensureServedDomainsFresh } from '@/lib/services/domains/servedDomainSnapshot'
import { headerHost } from '@/lib/services/guards/headerHost'
import { resolveSessionActor } from '@/lib/services/guards/sessionActor'
import { PdsError } from '@/lib/services/pds/errors'
import { getPdsOAuthConsentRequest } from '@/lib/services/pds/oauth/consent'

import { BlueskySignInCard } from './BlueskySignInCard'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Sign in with Bluesky' }

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

const single = (value: string | string[] | undefined): string | null =>
  typeof value === 'string' ? value : null

/**
 * The Bluesky sign-in screen on the served domain, where the PDS's authorize
 * endpoint sends the browser (`request_uri` names the pushed request). A
 * signed-out visitor signs in here first and comes back to the same request.
 */
const Page: FC<Props> = async ({ searchParams }) => {
  const database = getDatabase()
  if (!database) throw new Error('Fail to load database')
  const params = await searchParams
  const requestUri = single(params.request_uri)
  const clientId = single(params.client_id)

  const resolved = await resolveSessionActor(database)
  if (resolved.type === 'unauthenticated') {
    const back = new URLSearchParams()
    if (requestUri) back.set('request_uri', requestUri)
    if (clientId) back.set('client_id', clientId)
    const query = new URLSearchParams({
      redirectBack: `/oauth/bluesky?${back.toString()}`
    })
    return redirect(`/auth/signin?${query.toString()}`)
  }
  if (resolved.type === 'blocked') {
    return (
      <AuthCard
        title="Can't sign in to this app"
        description="This account can't sign in to apps right now."
      />
    )
  }

  await ensureServedDomainsFresh()
  const servedDomain = headerHost(await headers())
  try {
    const view = await getPdsOAuthConsentRequest({
      database,
      actor: resolved.actor,
      requestUri,
      servedDomain
    })
    // The card is a client component: pass only what it draws (never the
    // app's logo URL, which the screen does not load).
    return (
      <BlueskySignInCard
        requestUri={requestUri ?? ''}
        view={{
          client: { name: view.client.name, host: view.client.host },
          scopes: view.grantedScopes,
          spaceTitles: view.spaceTitles,
          spaceAuthorities: view.spaceAuthorities,
          accounts: view.accounts,
          autoApprove: view.autoApprove
        }}
      />
    )
  } catch (error) {
    // The request's own answers (expired, already answered, sign-in off, an
    // app that can't be verified) are the page; anything else is a 500.
    if (!(error instanceof PdsError)) throw error
    return (
      <AuthCard
        title="Can't sign in to this app"
        description={`${error.message} Go back to the app and try again.`}
      />
    )
  }
}

export default Page
