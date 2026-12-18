import { getActorsFromHandles } from '@/lib/database/domains/actor/lookups'
import { getDomainBlocksForDomains } from '@/lib/database/domains/admin/queries'
import type { DomainBlock } from '@/lib/database/domains/admin/types'
import type { Db } from '@/lib/database/kysely'
import { shouldSuspendDomainBlock } from '@/lib/services/federation/domainRules'
import { isPublicLocalProfile } from '@/lib/services/fediverseCreator/metadata'
import type { Actor } from '@/lib/types/domain/actor'
import type {
  StatusLinkPreview,
  StatusLinkPreviewAuthorAccount
} from '@/lib/types/domain/status'
import { isLocalAccountActor } from '@/lib/utils/blueskyId'
import {
  type FediverseCreatorHandle,
  formatFediverseCreator,
  parseFediverseCreator
} from '@/lib/utils/fediverseCreator'

/**
 * How a credit's account is looked up: `lookupActors` maps each handle (keyed
 * `user@domain`, as `formatFediverseCreator` writes it) to a stored actor, and
 * `getSuspendedDomains` names the domains the federation policy suspends (a
 * `suspend` domain block, `isDomainBlocked`'s rule). Neither may contact
 * another server: rendering a card must not reach a host a linked page chose.
 */
export interface LinkPreviewAuthorLookup {
  lookupActors(
    handles: FediverseCreatorHandle[]
  ): Promise<Map<string, Actor | null>>
  getSuspendedDomains(domains: string[]): Promise<Set<string>>
}

const getActorIdHost = (actor: Actor): string | null => {
  try {
    return new URL(actor.id).hostname.toLowerCase()
  } catch {
    return null
  }
}

// The domains a remote actor federates from: its handle's and its id's.
const getRemoteActorDomains = (actor: Actor): string[] =>
  [actor.domain.toLowerCase(), getActorIdHost(actor)].filter(
    (domain): domain is string => Boolean(domain)
  )

/** The domains among `domains` whose block rule suspends them. */
export const pickSuspendedDomains = (
  domains: string[],
  blocks: Record<string, DomainBlock | null>
): Set<string> =>
  new Set(
    domains.filter((domain) => {
      const block = blocks[domain]
      return block ? shouldSuspendDomainBlock(block) : false
    })
  )

/** The lookup over the database itself: one query per kind, per call. */
export const createLinkPreviewAuthorLookup = (
  db: Db
): LinkPreviewAuthorLookup => ({
  lookupActors: async (handles) => {
    const actors = await getActorsFromHandles(db, handles)
    return new Map(
      handles.map((handle) => [
        formatFediverseCreator(handle),
        actors.get(`${handle.username}@${handle.domain}`) ?? null
      ])
    )
  },
  getSuspendedDomains: async (domains) => {
    if (domains.length === 0) return new Set()
    return pickSuspendedDomains(
      domains,
      await getDomainBlocksForDomains(db, domains)
    )
  }
})

// Whether `actor` may be credited by a page on `cardUrl`'s host: the host is
// one of the actor's `attributionDomains` or a subdomain of one. This is
// Mastodon's own check (`Account#can_be_attributed_from?`): without it any page
// could put a "More from" link to any known account under its card.
export const canAttributeFrom = (actor: Actor, cardUrl: string): boolean => {
  let host: string
  try {
    host = new URL(cardUrl).hostname.toLowerCase()
  } catch {
    return false
  }
  return (actor.attributionDomains ?? []).some((value) => {
    const domain = value
      .trim()
      .toLowerCase()
      .replace(/^\.+|\.+$/g, '')
    return Boolean(domain) && (host === domain || host.endsWith(`.${domain}`))
  })
}

/**
 * Whether an account may be shown as a card's author at all. A local one only
 * as a profile anyone may be shown (`isPublicLocalProfile`); a remote one not
 * when it moved, is suspended or being deleted, or federates from a domain the
 * federation policy suspends.
 */
export const isCreditableActor = (
  actor: Actor,
  suspendedDomains: ReadonlySet<string>
): boolean => {
  if (isLocalAccountActor(actor)) return isPublicLocalProfile(actor)
  if (actor.movedTo || actor.suspendedAt || actor.deletionStatus) return false
  return !getRemoteActorDomains(actor).some((domain) =>
    suspendedDomains.has(domain)
  )
}

const toAuthorAccount = (actor: Actor): StatusLinkPreviewAuthorAccount => ({
  id: actor.id,
  username: actor.username,
  domain: actor.domain,
  name: actor.name ?? '',
  iconUrl: actor.iconUrl ?? null
})

/**
 * Fill in `authors[].account` for cards whose page names a
 * `fediverse:creator`. The handle is looked up among the actors this server
 * already stores, and the account is kept only when it may be credited from
 * the card's domain (`canAttributeFrom`) and may be shown at all
 * (`isCreditableActor`). Every distinct handle of the batch is looked up in
 * one call, and the domain policy read once for every remote actor found.
 */
export const resolveLinkPreviewAuthors = async <T extends StatusLinkPreview>(
  previews: T[],
  lookup: LinkPreviewAuthorLookup
): Promise<T[]> => {
  const handles = new Map<string, FediverseCreatorHandle>()
  for (const preview of previews) {
    for (const author of preview.authors ?? []) {
      const parsed = parseFediverseCreator(author.handle)
      if (parsed) handles.set(author.handle, parsed)
    }
  }
  if (handles.size === 0) return previews

  const actorsByHandle = await lookup
    .lookupActors([...handles.values()])
    .catch(() => new Map<string, Actor | null>())
  const remoteDomains = [
    ...new Set(
      [...actorsByHandle.values()]
        .filter((actor): actor is Actor =>
          Boolean(actor && !isLocalAccountActor(actor))
        )
        .flatMap(getRemoteActorDomains)
    )
  ]
  // A policy that cannot be read credits no remote account.
  const suspendedDomains = await lookup
    .getSuspendedDomains(remoteDomains)
    .catch(() => new Set(remoteDomains))

  const getActor = (handle: string) => {
    const parsed = handles.get(handle)
    return parsed
      ? (actorsByHandle.get(formatFediverseCreator(parsed)) ?? null)
      : null
  }

  return previews.map((preview) => {
    if (!preview.authors?.length) return preview
    return {
      ...preview,
      authors: preview.authors.map((author) => {
        const actor = getActor(author.handle)
        return {
          ...author,
          account:
            actor &&
            canAttributeFrom(actor, preview.url) &&
            isCreditableActor(actor, suspendedDomains)
              ? toAuthorAccount(actor)
              : null
        }
      })
    }
  })
}
