import { getBaseURL } from '@/lib/config'
import type { LocalDomainScope } from '@/lib/database/kysely/visibility/domainScope'
import { Database } from '@/lib/database/types'
import {
  getPaidDomain,
  isInLocalDomainScope
} from '@/lib/services/domains/localScope'
import type { Actor } from '@/lib/types/domain/actor'
import { parseAccountUrlHandle } from '@/lib/utils/accountHandle'

// Standard OStatus rel other servers look for to discover where to send a
// visitor who typed their handle into a remote "follow from your server"
// dialog. Mastodon guesses `/authorize_interaction` when it is absent, but
// other implementations do not, so advertise it.
export const REMOTE_FOLLOW_SUBSCRIBE_REL =
  'http://ostatus.org/schema/1.0/subscribe'

// FEP-3b86 activity intent for "interact with this object from my server"
// (follow, reply, boost, like), which Mastodon 4.6 advertises and prefers over
// the OStatus template. The Create intent (compose with text) is not offered:
// there is no page here that opens the composer with given text.
export const OBJECT_INTENT_REL = 'https://w3id.org/fep/3b86/Object'

export interface WebFingerLink {
  rel: string
  type?: string
  href?: string
  template?: string
}

export interface WebFingerResponse {
  subject: string
  aliases: string[]
  links: WebFingerLink[]
}

interface GetWebFingerParams {
  database: Database
  resource: string
  fallbackDomain?: string
  // The visited domain's `getLocalDomainScope`.
  scope?: LocalDomainScope | null
}

const getAccountFromResource = (
  resource: string,
  fallbackDomain?: string
): { username: string; domain: string; normalizedDomain: string } | null => {
  const trimmedResource = resource.trim()
  if (!trimmedResource) return null

  // Support ActivityPub actor URLs (/users/:username) and profile URLs (/@:username)
  if (/^https?:\/\//i.test(trimmedResource)) {
    const urlHandle = parseAccountUrlHandle(trimmedResource)
    if (urlHandle) {
      return {
        username: urlHandle.username,
        domain: urlHandle.domain,
        normalizedDomain: urlHandle.domain.toLowerCase()
      }
    }
    return null
  }

  const account = trimmedResource.toLowerCase().startsWith('acct:')
    ? trimmedResource.slice('acct:'.length)
    : trimmedResource
  const normalizedAccount = account.replace(/^@/, '')
  const parts = normalizedAccount.split('@')

  if (parts.length === 2) {
    const [username, domain] = parts.map((part) => part.trim())
    if (!username || !domain) return null

    return {
      username,
      domain,
      normalizedDomain: domain.toLowerCase()
    }
  }

  if (parts.length === 1 && fallbackDomain) {
    const username = parts[0].trim()
    const domain = fallbackDomain.trim()
    if (!username || !domain) return null

    return {
      username,
      domain,
      normalizedDomain: domain.toLowerCase()
    }
  }

  return null
}

export const getWebFingerResponse = async ({
  database,
  resource,
  fallbackDomain,
  scope = null
}: GetWebFingerParams): Promise<WebFingerResponse | null> => {
  const trimmedResource = resource.trim()
  let actor: Actor | null = null
  if (
    /^https?:\/\//i.test(trimmedResource) &&
    'getActorFromId' in database &&
    typeof database.getActorFromId === 'function'
  ) {
    actor = await database.getActorFromId({ id: trimmedResource })
  }

  // Try a URL as the immutable actor id before interpreting its path as a
  // handle. After a rename the URL still identifies the actor even when its
  // username and domain no longer match the current profile.
  const account = getAccountFromResource(trimmedResource, fallbackDomain)
  if (!actor && account) {
    actor =
      (await database.getActorFromUsername({
        username: account.username,
        domain: account.domain
      })) ??
      (account.domain === account.normalizedDomain
        ? null
        : await database.getActorFromUsername({
            username: account.username,
            domain: account.normalizedDomain
          }))
  }

  // This is not local actors
  if (!actor?.privateKey) return null

  // A paid domain and the server's others do not answer for each other. The id's
  // host counts too, so a renamed profile still resolves where it began.
  if (
    scope &&
    !isInLocalDomainScope(actor.domain, scope) &&
    !isInLocalDomainScope(new URL(actor.id).host, scope)
  ) {
    return null
  }

  const profilePageUrl =
    actor.type === 'Service'
      ? actor.id
      : `https://${actor.domain}/@${actor.username}`
  const profilePageLink =
    actor.type === 'Service'
      ? []
      : [
          {
            rel: 'http://webfinger.net/rel/profile-page',
            type: 'text/html',
            href: profilePageUrl
          }
        ]

  const isHistoricalHandle = Boolean(
    account &&
    (account.username.toLowerCase() !== actor.username.toLowerCase() ||
      account.normalizedDomain !== actor.domain.toLowerCase())
  )
  const historicalAliases =
    account && isHistoricalHandle
      ? [
          `https://${account.domain}/@${account.username}`,
          `acct:${account.username}@${account.normalizedDomain}`
        ]
      : []

  // A paid domain is a server of its own: its profiles never name the primary.
  const paidDomain = await getPaidDomain(database, actor.domain)
  const interactionBaseUrl = paidDomain ? `https://${paidDomain}` : getBaseURL()

  return {
    subject: `acct:${actor.username}@${actor.domain}`,
    aliases: [
      ...(actor.type === 'Service' ? [] : [profilePageUrl]),
      actor.id,
      ...historicalAliases
    ],
    links: [
      ...profilePageLink,
      {
        rel: 'self',
        type: 'application/activity+json',
        href: actor.id
      },
      {
        rel: 'self',
        type: 'application/ld+json; profile="https://www.w3.org/ns/activitystreams"',
        href: actor.id
      },
      // The template is instance-level rather than per-account, so it is built
      // from getBaseURL() (which honours ACTIVITIES_INSECURE_AUTH) instead of
      // this file's older hardcoded `https://${actor.domain}` profile URLs: the
      // consumer is a browser that has to end up signed in on THIS instance,
      // and sessions are anchored to the configured host. Concatenate rather
      // than building with URL/URLSearchParams — those percent-encode `{uri}`
      // to `%7Buri%7D` and break consumers doing a literal `.replace('{uri}')`.
      {
        rel: REMOTE_FOLLOW_SUBSCRIBE_REL,
        template: `${interactionBaseUrl}/authorize_interaction?uri={uri}`
      },
      {
        rel: OBJECT_INTENT_REL,
        template: `${interactionBaseUrl}/authorize_interaction?uri={object}`
      }
    ]
  }
}
