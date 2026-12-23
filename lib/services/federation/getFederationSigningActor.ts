import { Database } from '@/lib/database/types'
import { getPaidDomain } from '@/lib/services/domains/localScope'
import { isFederationSigningActor } from '@/lib/services/federation/instanceActor'
import type { JobMessage } from '@/lib/services/queue/type'
import { Actor } from '@/lib/types/domain/actor'
import { logger } from '@/lib/utils/logger'

/**
 * Who a federation request is made for: a local profile, or the domain of one
 * (`JobMessage.signingDomain`).
 */
export type FederationRequester = Actor | { domain?: string }

/**
 * Returns the dedicated headless federation signer for work done for
 * `requester`: the instance actor of its own domain when that is a paid domain
 * (`domains.signupPlan`), so remote servers never see the primary behind it,
 * else the primary's. Leave `requester` out for work done for no one profile.
 *
 * An actor that already is a headless signer is returned as it is, for callers
 * that resolved it earlier in the same flow. A user actor only picks the domain:
 * federation fetches never fall back to signing as a person.
 */
export const getFederationSigningActor = async (
  database: Database,
  requester?: FederationRequester | null
): Promise<Actor | undefined> => {
  if (
    requester &&
    'username' in requester &&
    isFederationSigningActor(requester)
  ) {
    return requester
  }

  const domain = requester
    ? await getPaidDomain(database, requester.domain)
    : null
  return (
    (await (domain
      ? database.getFederationSigningActor({ domain })
      : database.getFederationSigningActor())) ?? undefined
  )
}

/**
 * Best-effort variant of getFederationSigningActor for fetch paths that must
 * degrade to an unsigned request instead of failing: a resolution error is
 * logged (with the caller-provided context appended) and yields undefined.
 */
export const getFederationSigningActorSafe = async (
  database: Database,
  context: string,
  requester?: FederationRequester | null
): Promise<Actor | undefined> =>
  getFederationSigningActor(database, requester).catch((error) => {
    logger.warn({
      message: `Failed to resolve federation signing actor ${context}; falling back to an unsigned request`,
      error: error instanceof Error ? error.message : String(error)
    })
    return undefined
  })

/**
 * `message` with `signingDomain` set when `domain`, the one its delivery
 * arrived at, is a paid domain; the message as it is otherwise.
 */
export const withSigningDomain = async (
  database: Database,
  message: JobMessage,
  domain: string
): Promise<JobMessage> => {
  const signingDomain = await getPaidDomain(database, domain)
  return signingDomain ? { ...message, signingDomain } : message
}
