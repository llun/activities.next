import { ArrowLeft } from 'lucide-react'
import { Metadata } from 'next'
import { headers } from 'next/headers'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { FC } from 'react'

import { getAuthLogoSrc } from '@/app/(nosidebar)/getAuthLogoSrc'
import { getBaseURL } from '@/lib/config'
import { getDatabase } from '@/lib/database'
import {
  ACCOUNT_TARGET_MAX_LENGTH,
  resolveAccountTarget
} from '@/lib/services/actors/resolveAccountTarget'
import { ensureServedDomainsFresh } from '@/lib/services/domains/servedDomainSnapshot'
import { headerHost } from '@/lib/services/guards/headerHost'
import { resolveSessionActor } from '@/lib/services/guards/sessionActor'
import { resolveInteractionStatus } from '@/lib/services/statuses/resolveInteractionStatus'
import { getStatusDetailPath } from '@/lib/utils/getStatusDetailPath'

import { AuthorizeInteractionCard } from './AuthorizeInteractionCard'
import { AuthorizeInteractionError } from './AuthorizeInteractionError'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Follow',
  // The URL carries text a remote server chose; there is nothing here worth
  // indexing and every rendering of it is per-visitor.
  robots: { index: false, follow: false }
}

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

const BackToTimelineLink = () => (
  <div className="mb-4">
    <Link
      href="/"
      prefetch={false}
      className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
    >
      <ArrowLeft className="h-4 w-4" />
      <span>Back to timeline</span>
    </Link>
  </div>
)

/**
 * Mastodon-compatible remote-interaction landing page. Other servers send a
 * visitor here (via the `http://ostatus.org/schema/1.0/subscribe` or FEP-3b86
 * Object WebFinger templates, or by guessing this path) with the account to
 * follow, or the post to reply to, boost or like, in `uri`. An account gets
 * the follow card; a post opens its own page here, where every action is.
 */
const Page: FC<Props> = async ({ searchParams }) => {
  const database = getDatabase()
  if (!database) throw new Error('Database is not available')

  const rawUri = (await searchParams).uri
  const uri = (Array.isArray(rawUri) ? rawUri[0] : rawUri)?.trim() ?? ''

  if (!uri || uri.length > ACCOUNT_TARGET_MAX_LENGTH) {
    return (
      <div>
        <BackToTimelineLink />
        <AuthorizeInteractionError
          logoSrc={await getAuthLogoSrc()}
          title="Nothing to open"
          description="This link is missing the account or post to open. Open it again from the other server, or search for it here."
        />
      </div>
    )
  }

  // Resolve the viewer through the shared guard helper, so a suspended actor or
  // a disabled/unconfirmed account is refused BEFORE `resolveAccountTarget`
  // runs — that call performs outbound WebFinger/fetch work, and a credential
  // must never let a blocked session drive it.
  const resolved = await resolveSessionActor(database)

  if (resolved.type === 'blocked') {
    return (
      <div>
        <BackToTimelineLink />
        <AuthorizeInteractionError
          logoSrc={await getAuthLogoSrc()}
          title="You can't follow or interact right now"
          description="This account is suspended, disabled, or its e-mail address is not confirmed. Contact the server administrator if you think this is a mistake."
        />
      </div>
    )
  }

  // Bounce before resolving anything, so an anonymous visitor can never drive
  // an outbound fetch through this page.
  if (resolved.type === 'unauthenticated') {
    // Keep the sign-in redirect on the host the request arrived on so a login
    // started on a trusted alias domain is not bounced to ACTIVITIES_HOST;
    // inherit only the scheme from getBaseURL(). Same rule as /oauth/authorize.
    await ensureServedDomainsFresh()
    const requestHost = headerHost(await headers())
    const { protocol } = new URL(getBaseURL())
    const url = new URL('/auth/signin', `${protocol}//${requestHost}`)
    // Encode the uri into redirectBack's value first: searchParams.append
    // encodes the value once more, and the sign-in page decodes exactly once
    // (searchParams.get), so a uri containing `&` survives the round trip.
    url.searchParams.append(
      'redirectBack',
      `/authorize_interaction?uri=${encodeURIComponent(uri)}`
    )
    return redirect(url.toString())
  }

  const currentActor = resolved.actor

  const result = await resolveAccountTarget({
    database,
    input: uri,
    currentActor
  })

  // Not an account: a link may be a post (the Object intent). Opening it here
  // gives the visitor the reply, boost and like buttons Mastodon's page has.
  // `redirect` throws, so it must stay outside any try/catch.
  if (result.type === 'not-found' || result.type === 'invalid') {
    const status = await resolveInteractionStatus({
      database,
      currentActor,
      uri
    })
    const statusPath = status ? getStatusDetailPath(status) : null
    if (statusPath) return redirect(statusPath)
  }

  const logoSrc = await getAuthLogoSrc()
  const renderContent = () => {
    switch (result.type) {
      case 'resolved':
        return (
          <AuthorizeInteractionCard
            logoSrc={logoSrc}
            actor={result.actor}
            isSelf={result.actor.id === currentActor.id}
          />
        )
      case 'forbidden':
        return (
          <AuthorizeInteractionError
            logoSrc={logoSrc}
            title="Can't reach that server"
            description="This server does not federate with the server that account is on."
            uri={uri}
          />
        )
      case 'not-found':
        return (
          <AuthorizeInteractionError
            logoSrc={logoSrc}
            title="Account or post not found"
            description="We couldn't find that account or post, or it isn't one you can see from here."
            uri={uri}
          />
        )
      default:
        return (
          <AuthorizeInteractionError
            logoSrc={logoSrc}
            title="That doesn't look like an account or post"
            description="Expected an address like username@example.com, or a link to a profile or a post."
            uri={uri}
          />
        )
    }
  }

  return (
    <div>
      <BackToTimelineLink />
      {renderContent()}
    </div>
  )
}

export default Page
