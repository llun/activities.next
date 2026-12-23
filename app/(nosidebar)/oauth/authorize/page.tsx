import { headers } from 'next/headers'
import { notFound, redirect } from 'next/navigation'
import { FC } from 'react'

import { getAuthLogoSrc } from '@/app/(nosidebar)/getAuthLogoSrc'
import { getBaseURL } from '@/lib/config'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { ensureServedDomainsFresh } from '@/lib/services/domains/servedDomainSnapshot'
import { headerHost } from '@/lib/services/guards/headerHost'
import { matchesRegisteredRedirectUri } from '@/lib/services/oauth/matchRedirectUri'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'
import { isRealAvatar } from '@/lib/utils/isRealAvatar'
import { isUsableAccountActor } from '@/lib/utils/selectAccountActor'

import { type AuthorizeActorOption, AuthorizeCard } from './AuthorizeCard'
import {
  buildBetterAuthAuthorizeUrl,
  buildOAuthAuthorizePath,
  shouldDelegateToBetterAuth
} from './authorizeQuery'
import { SearchParams } from './types'

export const dynamic = 'force-dynamic'

interface Props {
  // Raw query params as Next.js provides them; SearchParams.safeParse below
  // produces the typed/coerced form.
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

const Page: FC<Props> = async ({ searchParams }) => {
  const database = getDatabase()
  if (!database) {
    throw new Error('Fail to load database')
  }

  const session = await getServerAuthSession()
  const rawParams = await searchParams
  const parsedResult = SearchParams.safeParse(rawParams)
  if (!parsedResult.success) {
    return notFound()
  }
  // `lang` is accepted for Mastodon compatibility but intentionally unused
  // (the consent UI is not localized); destructure it — and force_login /
  // link_refreshed, which are consumed right below — away so none of them is
  // ever forwarded to better-auth or into sign-in redirectBack URLs.
  const {
    force_login: forceLogin,
    lang: _lang,
    link_refreshed: linkRefreshed,
    ...params
  } = parsedResult.data

  // Validate the client request before involving the resource owner or handing
  // it to Better Auth. RFC 6749 §4.1.2.1: an unknown client_id or an
  // unregistered redirect_uri must be reported to the user and must NOT be
  // redirected to the requested redirect_uri.
  //
  // This has to happen ahead of the delegation below, and the reason is the RFC,
  // not the error copy: an unknown client must be reported without involving the
  // resource owner and without ever redirecting to the requested redirect_uri.
  // Before 1.7.10 Better Auth's authorize endpoint answered an unknown client
  // with `invalid_client / client_id is required` (the same message as a
  // missing client_id); from 1.7.10 it answers `client not found`. Either way
  // that happens after the visitor has already been through sign-in. Do not
  // remove this check on the grounds that /auth/error now explains
  // invalid_client well: it does, but that is downstream of the delegation this
  // check exists to prevent.
  const client = await database.getClientFromId({ clientId: params.client_id })
  if (!client) {
    return notFound()
  }

  // Validate redirect_uri against the registered URIs to prevent open redirect.
  // matchesRegisteredRedirectUri applies exactly the rule Better Auth's
  // authorize endpoint applies (including RFC 8252 §7.3 port-insensitive
  // loopback matching), so this gate can never be stricter than the delegate it
  // fronts — a plain `includes()` here would 404 the ephemeral-port loopback
  // redirect that native clients rely on.
  if (!matchesRegisteredRedirectUri(client.redirectUris, params.redirect_uri)) {
    return notFound()
  }

  const actor = await getActorFromSession(database, session)

  // Keep sign-in/consent redirects on the host the request actually arrived on
  // (a trusted alias domain falls back to the configured host otherwise) so a
  // login started on a custom domain isn't bounced to ACTIVITIES_HOST. Inherit
  // only the configured scheme (http for ACTIVITIES_INSECURE_AUTH) from
  // getBaseURL(); the validated request host is authoritative for host+port.
  await ensureServedDomainsFresh()
  const requestHost = headerHost(await headers())
  const { protocol } = new URL(getBaseURL())
  const requestBaseURL = `${protocol}//${requestHost}`

  // Mastodon `force_login=true` forces re-authentication even when a session
  // exists. redirectBack deliberately omits force_login: once the fresh login
  // happens the requirement is satisfied, and keeping it would bounce the
  // resumed request back to sign-in forever. The extra force_login param on
  // the sign-in URL tells that page to skip its already-authenticated
  // auto-resume so the form actually renders.
  if (!actor || !actor.account || forceLogin) {
    const url = new URL('/auth/signin', requestBaseURL)
    url.searchParams.append('redirectBack', buildOAuthAuthorizePath(params))
    if (forceLogin) url.searchParams.append('force_login', 'true')
    if (linkRefreshed) url.searchParams.append('link_refreshed', 'true')
    return redirect(url.toString())
  }

  if (shouldDelegateToBetterAuth(params)) {
    return redirect(buildBetterAuthAuthorizeUrl(params, requestBaseURL))
  }

  // Fetch all actors for this account. AuthorizeCard is a Client Component, so
  // its props are serialized to the browser: map each actor to the fields the
  // picker renders, never the stored Actor (its privateKey and Account secrets
  // would ride along in the RSC payload), and pass the client's display fields
  // rather than the row that carries its secret hash.
  //
  // Only usable actors are offered: a suspended or deleting actor cannot act,
  // and `actors/switch` refuses it, so listing it would present a choice that
  // fails with a server error. `currentActorId` is normally in this list, but
  // not always: when every actor on the account is unusable, `selectAccountActor`
  // still resolves one — so the session keeps an identity and every guarded
  // route answers 403 rather than the session silently losing it — and that
  // actor is filtered out here.
  const accountActors = await database.getActorsForAccount({
    accountId: actor.account.id
  })
  const actors: AuthorizeActorOption[] = accountActors
    .filter(isUsableAccountActor)
    .map((item) => ({
      id: item.id,
      username: item.username,
      domain: item.domain,
      name: item.name,
      iconUrl: item.iconUrl,
      tags: item.tags
    }))

  return (
    <div>
      <AuthorizeCard
        logoSrc={await getAuthLogoSrc()}
        searchParams={params}
        client={{ name: client.name ?? null, website: client.website ?? null }}
        actors={actors}
        account={{
          email: actor.account.email,
          name: actor.account.name,
          iconUrl: isRealAvatar(actor.account.iconUrl)
            ? actor.account.iconUrl
            : null
        }}
        currentActorId={actor.id}
      />
    </div>
  )
}

export default Page
