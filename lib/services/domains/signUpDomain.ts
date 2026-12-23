import { getConfig } from '@/lib/config'
import type { ServedDomainData } from '@/lib/database/domains/servedDomain/types'
import { Database } from '@/lib/database/types'
import type { BillingPlan } from '@/lib/services/billing/plans'
import { getPaidSignUpSetup } from '@/lib/services/billing/setup'
import { getResolvedServerSettings } from '@/lib/services/serverSettings'
import { normalizeServedDomainChoice } from '@/lib/utils/host'
import { logger } from '@/lib/utils/logger'
import { isEmailAllowed } from '@/lib/utils/normalizeEmail'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { getEnvDomainKind, getEnvDomains } from './adminDomains'
import { ensureServedDomainsFresh } from './servedDomainSnapshot'
import { DEFAULT_DAILY_SIGN_UPS, getSignUpWindowStart } from './signUpLimit'

/**
 * Who may sign up on the domain a request arrived on, and where the first
 * actor lives.
 *
 * - The primary domain (ACTIVITIES_HOST) uses the server's own
 *   `registrations.open` / `registrations.allowEmails`, as before.
 * - Any other served domain uses its Admin › Served domains row: an
 *   ACTIVITIES_TRUSTED_HOSTS entry or an active row an admin added. Without a
 *   row, or with sign-ups off on it, sign-up on that domain is closed. There
 *   is no fallback to the primary: a visitor on run.example never ends up
 *   with a profile on social.example, at sign-up or later
 *   (`filterActorDomainsForAccount` holds a new profile on another env
 *   domain to that domain's own sign-up rules).
 * - A domain whose row names a plan (`signupPlan`) takes sign-ups only once
 *   everything paid hosting needs is set up (`getPaidSignUpSetup`); until then
 *   it is closed like any other closed domain, whatever its sign-up switch.
 *   It also takes only so many accounts in 24 hours (`signupDailyLimit`).
 * - Any other host (a wildcard-matched preview host, an untrusted Host that
 *   fell back) is closed unless it IS the primary.
 */
export type SignUpDomain = {
  // The normalised authority the first actor is created on.
  domain: string
  // What the sign-up page calls the domain: the visited domain's identity
  // name (`resolveDomainIdentity`: its own name while its row is usable, else
  // the server's), else the domain.
  displayName: string
  source: 'primary' | 'env' | 'database' | 'other'
  // Whether a new account may sign up here now.
  open: boolean
  // True when sign-ups are closed only because the domain already took as many
  // accounts in the last 24 hours as it may.
  full: boolean
  allowEmails: string[]
  // The plan a new account here has to pay for; null when sign-up is free.
  plan: BillingPlan | null
  // How many accounts may sign up here in 24 hours; null for no limit.
  dailyLimit: number | null
}

// A usable row's sign-up switch, which on a domain that sells a plan counts
// only once paid hosting is set up.
const takesSignUps = async (
  database: Database,
  row: Pick<ServedDomainData, 'domain' | 'signupsOpen' | 'signupPlan'>
): Promise<boolean> =>
  row.signupsOpen &&
  (!row.signupPlan || (await getPaidSignUpSetup(database, row.domain)).ready)

export const resolveSignUpDomain = async (
  database: Database,
  // The request's served host (`headerHost`), which is already trust-filtered.
  host: string | null | undefined
): Promise<SignUpDomain> => {
  await ensureServedDomainsFresh()
  const env = getEnvDomains()
  const primary = env.primary ?? getConfig().host
  const domain = normalizeServedDomainChoice(host) ?? primary
  const kind = getEnvDomainKind(domain, env)

  if (kind === 'primary') {
    const settings = await getResolvedServerSettings(database)
    return {
      domain,
      displayName: settings.instance.name || domain,
      source: 'primary',
      open: settings.registrations.open,
      full: false,
      allowEmails: settings.registrations.allowEmails,
      plan: null,
      dailyLimit: null
    }
  }

  const [row, settings] = await Promise.all([
    database.getServedDomain({ domain }),
    getResolvedServerSettings(database)
  ])
  // An env domain's row is stored off (its trust comes from the env); a row
  // an admin added counts only while it is on.
  const usable = row && (kind === 'env' || row.status === 'on')
  const plan = (usable && row.signupPlan) || null
  const dailyLimit =
    usable && plan ? (row.signupDailyLimit ?? DEFAULT_DAILY_SIGN_UPS) : null
  const takes = Boolean(usable && (await takesSignUps(database, row)))
  const full =
    takes &&
    dailyLimit !== null &&
    (await database.countSignUps({
      domain,
      since: getSignUpWindowStart()
    })) >= dailyLimit
  return {
    domain,
    // The identity name, from the row this read already has (the same
    // usable-row rule as resolveDomainIdentity).
    displayName: (usable && row.name) || settings.instance.name || domain,
    source: kind === 'env' ? 'env' : row ? 'database' : 'other',
    open: takes && !full,
    full,
    // An unreadable list leaves `open` false, so empty refuses everyone.
    allowEmails: (usable && row.allowedEmails) || [],
    plan,
    dailyLimit
  }
}

// A domain's own allowed-emails list. An empty list means anyone only while
// sign-ups are open there: a closed domain with no list (the default of a new
// row) lets nobody in on its own say-so.
const isEmailAllowedOnDomain = (
  allowEmails: string[],
  signupsOpen: boolean,
  email: string
): boolean =>
  allowEmails.length > 0 ? isEmailAllowed(allowEmails, email) : signupsOpen

/**
 * The allowed-emails gate for an existing account at sign-in: the server's
 * `registrations.allowEmails` as before, or the allowed emails of a domain one
 * of the account's profiles lives on, so a person who joined run.example under
 * its own list is not locked out by the primary's. An empty list on the domain
 * the account signed up on (`accounts.signUpDomain`, null for an account that
 * predates it and so signed up on the primary) lets it in even after sign-ups
 * close there, as closing sign-ups on the primary locks no member out; on any
 * other profile domain an empty list counts only while sign-ups are open. A
 * domain whose list cannot be read lets nobody in on its own say-so.
 */
export const isEmailAllowedForAccount = async (
  database: Database,
  email: string,
  accountId: string
): Promise<boolean> => {
  const settings = await getResolvedServerSettings(database)
  if (isEmailAllowed(settings.registrations.allowEmails, email)) return true

  const env = getEnvDomains()
  const account = await database.getAccountFromId({ id: accountId })
  if (!account) return false
  const signUpDomain = normalizeServedDomainChoice(account.signUpDomain)
  const actors = await database.getActorsForAccount({ accountId })
  const domains = [
    ...new Set(
      actors
        .map((actor) => normalizeServedDomainChoice(actor.domain))
        .filter((domain): domain is string => Boolean(domain))
        .filter((domain) => getEnvDomainKind(domain, env) !== 'primary')
    )
  ]
  for (const domain of domains) {
    const row = await database.getServedDomain({ domain })
    const usable =
      row && (getEnvDomainKind(domain, env) === 'env' || row.status === 'on')
    if (
      usable &&
      row.allowedEmails &&
      isEmailAllowedOnDomain(
        row.allowedEmails,
        domain === signUpDomain || (await takesSignUps(database, row)),
        email
      )
    ) {
      return true
    }
  }
  return false
}

/**
 * The allowed-emails gate for an account that has not confirmed yet changing
 * its address (`POST /api/v1/emails/confirmations`): only the list of the
 * domain it signed up on, `domain` (its actor's), as at sign-up. The primary
 * uses the server's `registrations.allowEmails` as before; any other domain
 * uses its own row, and is closed when that domain is no longer usable. The
 * server's list never stands in for another domain's here, or an empty primary
 * list would let a run.example sign-up swap in an address run.example refuses.
 */
export const isEmailAllowedForSignUpDomain = async (
  database: Database,
  email: string,
  domain: string
): Promise<boolean> => {
  if (!normalizeServedDomainChoice(domain)) return false
  const signUp = await resolveSignUpDomain(database, domain)
  if (signUp.source === 'primary') {
    return isEmailAllowed(signUp.allowEmails, email)
  }
  // The account already signed up, so today's limit does not concern it.
  return isEmailAllowedOnDomain(
    signUp.allowEmails,
    signUp.open || signUp.full,
    email
  )
}

/**
 * Of `domains` (normalised), the ones account `accountId` may add a profile
 * on: `POST /api/v1/actors` refuses the rest and `GET /api/v1/actors/domains`
 * does not offer them. An account that signed up on a domain other than the
 * primary (`accounts.signUpDomain`) was admitted under that domain's rules
 * only, so an env domain (the primary or a concrete ACTIVITIES_TRUSTED_HOSTS
 * entry) other than its own counts only when that domain would admit its
 * email at sign-up now (`resolveSignUpDomain`: open, and its list allows the
 * address) or the account already has a profile there. An account that signed
 * up on the primary, or predates the column, keeps every domain; a domain an
 * admin added stays decided by its "Existing users can add profiles here".
 *
 * A domain that sells a plan (`signupPlan`) keeps to itself both ways: an
 * account that signed up on one has profiles only there, and nobody else may
 * add one there except an admin.
 */
export const filterActorDomainsForAccount = async (
  database: Database,
  accountId: string,
  domains: readonly string[]
): Promise<string[]> => {
  const env = getEnvDomains()
  const account = await database.getAccountFromId({ id: accountId })
  if (!account) return []
  const signUpDomain = normalizeServedDomainChoice(account.signUpDomain)
  const paidDomains = new Set(
    (await database.getServedDomains())
      .filter(
        (row) =>
          // The primary follows the server's settings and never sells a plan.
          row.signupPlan && getEnvDomainKind(row.domain, env) !== 'primary'
      )
      .map((row) => row.domain)
  )
  if (signUpDomain && paidDomains.has(signUpDomain)) {
    return domains.filter((domain) => domain === signUpDomain)
  }
  const candidates =
    account.role === 'admin'
      ? [...domains]
      : domains.filter((domain) => !paidDomains.has(domain))
  if (!signUpDomain || getEnvDomainKind(signUpDomain, env) === 'primary') {
    return candidates
  }

  const actors = await database.getActorsForAccount({ accountId })
  const owned = new Set(
    actors.map((actor) => normalizeServedDomainChoice(actor.domain))
  )
  const allowed: string[] = []
  for (const domain of candidates) {
    if (
      !getEnvDomainKind(domain, env) ||
      domain === signUpDomain ||
      owned.has(domain) ||
      // Only an admin still has one of these among the candidates.
      paidDomains.has(domain)
    ) {
      allowed.push(domain)
      continue
    }
    const signUp = await resolveSignUpDomain(database, domain)
    if (signUp.open && isEmailAllowed(signUp.allowEmails, account.email)) {
      allowed.push(domain)
    }
  }
  return allowed
}

/**
 * `resolveSignUpDomain(...).open` for the public discovery documents
 * (`/api/v1/instance`, `/api/v2/instance`), which must not fail: null when
 * there is no database, or when the lookup fails on the primary, so the caller
 * can fall back to the server setting it already has. A failed lookup for any
 * other domain reports closed: the primary's setting says nothing about it.
 */
export const resolveSignUpOpenSafely = async (
  database: Database | null | undefined,
  host: string | null | undefined
): Promise<boolean | null> => {
  if (!database) return null
  try {
    return (await resolveSignUpDomain(database, host)).open
  } catch (error) {
    logger.error({
      message: 'Failed to resolve the sign-up domain',
      err: toLoggableError(error)
    })
    const env = getEnvDomains()
    const domain = normalizeServedDomainChoice(host) ?? env.primary ?? ''
    return getEnvDomainKind(domain, env) === 'primary' ? null : false
  }
}
