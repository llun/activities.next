import { getConfig } from '@/lib/config'
import { getPdsConfig } from '@/lib/config/blueskyPds'
import type {
  DomainCheckResult,
  LocalActorOnDomain,
  ServedDomainData,
  UpdateServedDomainParams
} from '@/lib/database/domains/servedDomain/types'
import { Database } from '@/lib/database/types'
import { isUniqueConstraintError } from '@/lib/database/utils/isUniqueConstraintError'
import { checkPaidSignUpSetup } from '@/lib/services/billing/setup'
import { isActorModerationBlocked } from '@/lib/services/guards/accountState'
import {
  getInstanceContactAccount,
  getInstanceContactEmail
} from '@/lib/services/mastodon/instance'
import {
  getResolvedServerSettings,
  getServerSettingsView
} from '@/lib/services/serverSettings'
import { isLocalAccountActor } from '@/lib/utils/blueskyId'
import { normalizeServedDomainChoice } from '@/lib/utils/host'

import type {
  AddDomainError,
  AdminDomain,
  AdminDomainDetail,
  AdminDomainList,
  AdminDomainSettingsPatch,
  ServerIdentityView
} from './adminDomainTypes'
import { canBeDomainContact } from './contactProfile'
import { checkDomainReachability } from './domainCheck'
import { invalidateDomainIdentityCache } from './domainIdentityCache'
import { type EnvDomains, getEnvDomainKind, getEnvDomains } from './envDomains'
import { getLocalDomainMatcher } from './localDomains'
import { refreshServedDomainsAfterWrite } from './servedDomainSnapshot'

export { getEnvDomainKind, getEnvDomains }
export type { EnvDomains }

const toAdminDomain = (
  row: ServedDomainData,
  source: AdminDomain['source'],
  profiles: number
): AdminDomain => ({
  domain: row.domain,
  source,
  name: row.name,
  // An env domain is on whatever its row says: trust comes from the env.
  status: source === 'database' ? row.status : 'on',
  profiles,
  signupsOpen: row.signupsOpen,
  // An unreadable list shows as empty; its sign-ups are already closed.
  allowedEmails: row.allowedEmails ?? [],
  allowExistingUsers: source === 'database' ? row.allowExistingUsers : true,
  lastCheckedAt: row.lastCheckedAt,
  lastCheck: row.lastCheckResult
})

const emptyRow = (domain: string): ServedDomainData => ({
  id: '',
  domain,
  status: 'off',
  name: null,
  description: null,
  contactEmail: null,
  contactActorId: null,
  emailFromAddress: null,
  disabledFeatures: [],
  signupsOpen: false,
  allowedEmails: [],
  allowExistingUsers: false,
  signupPlan: null,
  signupDailyLimit: null,
  blueskyHostingPolicy: null,
  blueskyHostingAllowEmails: null,
  blueskyHostingAllowActors: null,
  blueskyBareHandleActorId: null,
  blueskyClientSignIn: null,
  lastCheckedAt: null,
  lastCheckStatus: null,
  lastCheckResult: null,
  createdAt: 0,
  updatedAt: 0
})

/** Every domain for the list page: the primary, the env domains, the rows, the wildcards. */
export const getAdminDomainList = async (
  database: Database
): Promise<AdminDomainList> => {
  const env = getEnvDomains()
  const [rows, settings] = await Promise.all([
    database.getServedDomains(),
    getResolvedServerSettings(database)
  ])
  const rowsByDomain = new Map(rows.map((row) => [row.domain, row]))
  const allDomains = [
    ...(env.primary ? [env.primary] : []),
    ...env.trusted,
    ...rows
      .map((row) => row.domain)
      .filter(
        (domain) => domain !== env.primary && !env.trusted.includes(domain)
      )
  ]
  const counts = await database.countLocalActorsByDomain({
    domains: allDomains
  })

  const domains: AdminDomain[] = []
  if (env.primary) {
    domains.push({
      ...toAdminDomain(emptyRow(env.primary), 'primary', 0),
      name: settings.instance.name || null,
      profiles: counts[env.primary] ?? 0,
      signupsOpen: settings.registrations.open,
      allowedEmails: settings.registrations.allowEmails
    })
  }
  for (const domain of env.trusted) {
    domains.push(
      toAdminDomain(
        rowsByDomain.get(domain) ?? emptyRow(domain),
        'env',
        counts[domain] ?? 0
      )
    )
  }
  for (const row of rows) {
    if (getEnvDomainKind(row.domain, env)) continue
    domains.push(toAdminDomain(row, 'database', counts[row.domain] ?? 0))
  }

  return {
    domains,
    wildcards: env.wildcards.map((rule) => ({ rule }))
  }
}

/**
 * One domain's page, with its own identity and policies; null when the domain
 * is neither in the env nor a row. On the primary, description, contact email
 * and policies are null (it uses the server's, Admin › Server settings); its name
 * mirrors the server's name. Its Bluesky hosting setting is its own, so it
 * comes from the row like any other domain's.
 */
export const getAdminDomain = async (
  database: Database,
  domain: string
): Promise<AdminDomainDetail | null> => {
  const normalized = normalizeServedDomainChoice(domain)
  if (!normalized) return null
  const { domains } = await getAdminDomainList(database)
  const item = domains.find((entry) => entry.domain === normalized)
  if (!item) return null
  const row = await database.getServedDomainWithPolicies({
    domain: normalized
  })
  const isPrimary = item.source === 'primary'
  return {
    ...item,
    description: isPrimary ? null : (row?.description ?? null),
    contactEmail: isPrimary ? null : (row?.contactEmail ?? null),
    contactProfile: isPrimary
      ? null
      : await describeProfile(database, row?.contactActorId ?? null),
    emailFromAddress: isPrimary ? null : (row?.emailFromAddress ?? null),
    termsOfService: isPrimary ? null : (row?.termsOfService ?? null),
    privacyPolicy: isPrimary ? null : (row?.privacyPolicy ?? null),
    termsOfServiceUpdatedAt: isPrimary
      ? null
      : (row?.termsOfServiceUpdatedAt ?? null),
    privacyPolicyUpdatedAt: isPrimary
      ? null
      : (row?.privacyPolicyUpdatedAt ?? null),
    disabledFeatures: isPrimary ? [] : (row?.disabledFeatures ?? []),
    blueskyHostingPolicy: row?.blueskyHostingPolicy ?? null,
    blueskyHostingAllowEmails: row?.blueskyHostingAllowEmails ?? null,
    blueskyHostingAllowActors: row?.blueskyHostingAllowActors ?? null,
    blueskyBareHandleHolder: await describeProfile(
      database,
      row?.blueskyBareHandleActorId ?? null
    ),
    blueskyClientSignIn: row?.blueskyClientSignIn ?? null,
    signupPlan: isPrimary ? null : (row?.signupPlan ?? null),
    signupDailyLimit: isPrimary ? null : (row?.signupDailyLimit ?? null),
    paidSignUpSetup:
      !isPrimary && row?.signupPlan
        ? await checkPaidSignUpSetup(database, normalized, row.signupPlan)
        : null
  }
}

/**
 * The server's identity as a domain page shows it beside "Same as server":
 * Admin › Server settings' resolved values, and whether the server has terms and a
 * privacy policy (never their text).
 */
export const getServerIdentityView = async (
  database: Database
): Promise<ServerIdentityView> => {
  const [view, contactAccount] = await Promise.all([
    getServerSettingsView(database),
    getInstanceContactAccount(database)
  ])
  const { instance, policies } = view.settings
  return {
    name: instance.name,
    description: instance.description,
    // What the instance API serves when no contact email is set.
    contactEmail: instance.contactEmail || getInstanceContactEmail(getConfig()),
    contactAccount: contactAccount ? `@${contactAccount.acct}` : null,
    terms: {
      set: policies.termsOfService.trim() !== '',
      updatedAt: view.updatedAt['policies.termsOfService'] ?? null
    },
    privacy: {
      set: policies.privacyPolicy.trim() !== '',
      updatedAt: view.updatedAt['policies.privacyPolicy'] ?? null
    }
  }
}

export type AddDomainResult =
  | { type: 'added'; domain: AdminDomain }
  | { type: 'error'; error: AddDomainError }

const getKnownHosts = (env: EnvDomains) => [
  ...(env.primary ? [env.primary] : []),
  ...env.trusted
]

const runCheck = (domain: string, env: EnvDomains) =>
  checkDomainReachability({ domain, knownHosts: getKnownHosts(env) })

/** Normalises and validates `rawDomain`, runs the check and saves it as off. */
export const addDomain = async (
  database: Database,
  rawDomain: string,
  check: (domain: string) => Promise<DomainCheckResult> = (domain) =>
    runCheck(domain, getEnvDomains())
): Promise<AddDomainResult> => {
  if (rawDomain.includes('*')) return { type: 'error', error: 'wildcard' }
  const domain = normalizeServedDomainChoice(rawDomain)
  if (!domain) return { type: 'error', error: 'invalid' }
  const env = getEnvDomains()
  const kind = getEnvDomainKind(domain, env)
  if (kind) return { type: 'error', error: kind }
  if (await database.getServedDomain({ domain })) {
    return { type: 'error', error: 'exists' }
  }

  const result = await check(domain)
  try {
    const row = await database.createServedDomain({
      domain,
      status: 'off',
      check: result
    })
    return { type: 'added', domain: toAdminDomain(row, 'database', 0) }
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      return { type: 'error', error: 'exists' }
    }
    throw error
  }
}

/** Check again. Null for a domain without a row or an env domain. */
export const recheckDomain = async (
  database: Database,
  domain: string,
  check: (domain: string) => Promise<DomainCheckResult> = (target) =>
    runCheck(target, getEnvDomains())
): Promise<AdminDomainDetail | null> => {
  if (getEnvDomainKind(domain)) return null
  const existing = await database.getServedDomain({ domain })
  if (!existing) return null
  const result = await check(domain)
  // A domain that no longer passes stays as it is: turning it off is the
  // admin's call, made in the Turn off box.
  const row = await database.updateServedDomain({ domain, check: result })
  if (!row) return null
  return getAdminDomain(database, row.domain)
}

export type SetDomainStatusResult =
  | { type: 'updated'; domain: AdminDomainDetail }
  | { type: 'not-found' }
  | { type: 'locked' }
  | { type: 'check-failed'; domain: AdminDomainDetail }
  | { type: 'has-profiles'; actors: LocalActorOnDomain[] }

/**
 * Turns a database domain on or off. Turning on runs the check again and only
 * turns the domain on when it passes, so a stale "passed" cannot put a domain
 * that has since moved away back into trust. Turning off is refused while any
 * local actor uses the domain as its handle or its identity host: their
 * profile URLs and federated ids would stop resolving.
 */
export const setDomainStatus = async (
  database: Database,
  domain: string,
  status: 'on' | 'off',
  check: (domain: string) => Promise<DomainCheckResult> = (target) =>
    runCheck(target, getEnvDomains())
): Promise<SetDomainStatusResult> => {
  if (getEnvDomainKind(domain)) return { type: 'locked' }
  const existing = await database.getServedDomain({ domain })
  if (!existing) return { type: 'not-found' }

  if (status === 'on') {
    const result = await check(domain)
    if (!result.passed) {
      await database.updateServedDomain({ domain, check: result })
      await refreshServedDomainsAfterWrite(database)
      const current = await getAdminDomain(database, domain)
      return current
        ? { type: 'check-failed', domain: current }
        : { type: 'not-found' }
    }
    await database.updateServedDomain({ domain, status: 'on', check: result })
  } else {
    const actors = await database.getLocalActorsOnDomain({ domain })
    if (actors.length > 0) return { type: 'has-profiles', actors }
    await database.updateServedDomain({ domain, status: 'off' })
  }
  await refreshServedDomainsAfterWrite(database)
  // An off domain falls back to the server identity at once here.
  invalidateDomainIdentityCache(database)
  const updated = await getAdminDomain(database, domain)
  return updated ? { type: 'updated', domain: updated } : { type: 'not-found' }
}

export type UpdateDomainSettingsResult =
  | { type: 'updated'; domain: AdminDomainDetail }
  | { type: 'not-found' }
  | { type: 'primary' }
  | { type: 'invalid-holder' }
  | { type: 'invalid-contact' }
  | { type: 'holder-blocked'; acct: string | null }

type PolicyValues = Pick<
  UpdateServedDomainParams,
  | 'termsOfService'
  | 'termsOfServiceUpdatedAt'
  | 'privacyPolicy'
  | 'privacyPolicyUpdatedAt'
>

// The text and date to store for one policy: the date moves to now only when
// the text really changed, and is cleared with the text.
const policyValues = (
  key: 'termsOfService' | 'privacyPolicy',
  next: string | null | undefined,
  current: string | null,
  now: number
): PolicyValues => {
  if (next === undefined || next === current) return {}
  const updatedAt = next === null ? null : now
  return key === 'termsOfService'
    ? { termsOfService: next, termsOfServiceUpdatedAt: updatedAt }
    : { privacyPolicy: next, privacyPolicyUpdatedAt: updatedAt }
}

// The holder the bare-handle box names: an admin's profile on a domain this
// server serves, neither suspended nor disabled. Undefined when `handle` names none; the
// read-time rule (eligibleClaimHolderIds) checks the same again on every use.
const resolveBareHandleHolder = async (
  database: Database,
  handle: string
): Promise<string | undefined> => {
  const at = handle.lastIndexOf('@')
  const username = handle.slice(0, at)
  const actorDomain = normalizeServedDomainChoice(handle.slice(at + 1))
  if (at <= 0 || !actorDomain) return undefined
  // A profile on a domain this server no longer serves cannot be named.
  const isServedDomain = await getLocalDomainMatcher(database)
  if (!isServedDomain(actorDomain)) return undefined
  const actor = await database.getActorFromUsername({
    username,
    domain: actorDomain
  })
  if (
    !isLocalAccountActor(actor) ||
    actor.account.role !== 'admin' ||
    isActorModerationBlocked(actor)
  ) {
    return undefined
  }
  return actor.id
}

// The profile the contact setting names, or undefined when `handle` is not a
// profile that can be `domain`'s contact.
const resolveDomainContact = async (
  database: Database,
  domain: string,
  handle: string
): Promise<string | undefined> => {
  const [username, actorDomain] = handle.split('@')
  if (actorDomain !== domain) return undefined
  const actor = await database.getActorFromUsername({ username, domain })
  return canBeDomainContact(actor, domain) ? actor.id : undefined
}

// `username@domain` of a stored profile, or null when there is none (or it
// is gone).
const describeProfile = async (
  database: Database,
  actorId: string | null
): Promise<string | null> => {
  if (!actorId) return null
  const actor = await database.getActorFromId({ id: actorId })
  return actor ? `${actor.username}@${actor.domain}` : null
}

const HOSTING_KEYS = [
  'blueskyHostingPolicy',
  'blueskyHostingAllowEmails',
  'blueskyHostingAllowActors',
  'blueskyBareHandleHolder',
  'blueskyClientSignIn'
] as const

const hasHostingFields = (patch: AdminDomainSettingsPatch) =>
  HOSTING_KEYS.some((key) => patch[key] !== undefined)

// The primary's sign-ups, identity and policies are Admin › Server settings,
// but its Bluesky hosting setting is its own: a patch carrying only that is
// saved on its row like any other domain's.
const isHostingOnlyPatch = (patch: AdminDomainSettingsPatch) =>
  hasHostingFields(patch) &&
  !Object.entries(patch).some(
    ([key, value]) =>
      value !== undefined && !(HOSTING_KEYS as readonly string[]).includes(key)
  )

/**
 * Saves a domain's Registrations, Identity, Policies or Bluesky hosting box:
 * whatever `patch` carries, the rest stays. Null on an identity or policy
 * field means "Same as server". A concrete env domain gets a row the first
 * time (stored off: its trust comes from the env, never from the row). The
 * primary's other settings are Admin › Server settings.
 */
// Whether this save turns the domain's effective "Sign in from Bluesky apps"
// off (its row's value, else ACTIVITIES_BLUESKY_PDS's `clientSignIn`): then
// every app session on the domain ends with the save.
const endsAppSignIn = (
  domain: string,
  existing: { blueskyClientSignIn: boolean | null } | null,
  patch: AdminDomainSettingsPatch
): boolean => {
  if (patch.blueskyClientSignIn === undefined) return false
  const fromEnv = getPdsConfig()?.[domain]?.clientSignIn ?? false
  const before = existing?.blueskyClientSignIn ?? fromEnv
  const after = patch.blueskyClientSignIn ?? fromEnv
  return before && !after
}

export const updateDomainSettings = async (
  database: Database,
  domain: string,
  patch: AdminDomainSettingsPatch
): Promise<UpdateDomainSettingsResult> => {
  const kind = getEnvDomainKind(domain)
  if (kind === 'primary' && !isHostingOnlyPatch(patch)) {
    return { type: 'primary' }
  }
  const existing = await database.getServedDomainWithPolicies({ domain })
  if (!existing && kind === null) return { type: 'not-found' }

  let blueskyBareHandleActorId: string | null | undefined
  if (patch.blueskyBareHandleHolder !== undefined) {
    blueskyBareHandleActorId = patch.blueskyBareHandleHolder
      ? await resolveBareHandleHolder(database, patch.blueskyBareHandleHolder)
      : null
    if (blueskyBareHandleActorId === undefined) {
      return { type: 'invalid-holder' }
    }
    // Another profile's live hosted account keeping the domain as its handle
    // would block the holder (one live repo per handle): it moves off first.
    if (blueskyBareHandleActorId) {
      const repo = await database.getPdsRepoByHandle({ handle: domain })
      // The repo's hosting profile (blueskyAccount/owner.ts) is the one named.
      const profileId = repo
        ? await database.getBlueskyHostingProfileId({ actorId: repo.actorId })
        : null
      if (profileId && profileId !== blueskyBareHandleActorId) {
        const user = await database.getActorFromId({ id: profileId })
        return {
          type: 'holder-blocked',
          acct: user ? `${user.username}@${user.domain}` : null
        }
      }
    }
  }

  let contactActorId: string | null | undefined
  if (patch.contactProfile !== undefined) {
    contactActorId = patch.contactProfile
      ? await resolveDomainContact(database, domain, patch.contactProfile)
      : null
    if (contactActorId === undefined) return { type: 'invalid-contact' }
  }

  const now = Date.now()
  const values = {
    ...(patch.signupsOpen !== undefined
      ? { signupsOpen: patch.signupsOpen }
      : null),
    ...(patch.allowedEmails !== undefined
      ? { allowedEmails: patch.allowedEmails }
      : null),
    // Env domains always let existing users add profiles.
    ...(patch.allowExistingUsers !== undefined && kind !== 'env'
      ? { allowExistingUsers: patch.allowExistingUsers }
      : null),
    ...(patch.name !== undefined ? { name: patch.name } : null),
    ...(patch.description !== undefined
      ? { description: patch.description }
      : null),
    ...(patch.contactEmail !== undefined
      ? { contactEmail: patch.contactEmail }
      : null),
    ...(contactActorId !== undefined ? { contactActorId } : null),
    ...(patch.emailFromAddress !== undefined
      ? { emailFromAddress: patch.emailFromAddress }
      : null),
    ...(patch.disabledFeatures !== undefined
      ? { disabledFeatures: patch.disabledFeatures }
      : null),
    ...(patch.blueskyHostingPolicy !== undefined
      ? { blueskyHostingPolicy: patch.blueskyHostingPolicy }
      : null),
    ...(patch.blueskyHostingAllowEmails !== undefined
      ? { blueskyHostingAllowEmails: patch.blueskyHostingAllowEmails }
      : null),
    ...(patch.blueskyHostingAllowActors !== undefined
      ? { blueskyHostingAllowActors: patch.blueskyHostingAllowActors }
      : null),
    ...(blueskyBareHandleActorId !== undefined
      ? { blueskyBareHandleActorId }
      : null),
    ...(patch.blueskyClientSignIn !== undefined
      ? { blueskyClientSignIn: patch.blueskyClientSignIn }
      : null),
    ...(patch.signupPlan !== undefined
      ? { signupPlan: patch.signupPlan }
      : null),
    ...(patch.signupDailyLimit !== undefined
      ? { signupDailyLimit: patch.signupDailyLimit }
      : null),
    ...(endsAppSignIn(domain, existing, patch)
      ? { endPdsSessions: true }
      : null),
    ...policyValues(
      'termsOfService',
      patch.termsOfService,
      existing?.termsOfService ?? null,
      now
    ),
    ...policyValues(
      'privacyPolicy',
      patch.privacyPolicy,
      existing?.privacyPolicy ?? null,
      now
    )
  }
  if (existing) {
    await database.updateServedDomain({ domain, ...values })
  } else {
    try {
      await database.createServedDomain({ domain, status: 'off', ...values })
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error
      await database.updateServedDomain({ domain, ...values })
    }
  }
  // Identity and hosting writes change no trust, so the snapshot needs no
  // refresh: the hosted-account checks read the domain's row directly.
  invalidateDomainIdentityCache(database)
  const updated = await getAdminDomain(database, domain)
  return updated ? { type: 'updated', domain: updated } : { type: 'not-found' }
}

export type RemoveDomainResult =
  | { type: 'removed' }
  | { type: 'not-found' }
  | { type: 'locked' }
  | { type: 'on' }
  | { type: 'has-profiles'; actors: LocalActorOnDomain[] }

/** Removes a database domain that is off and has no profiles. */
export const removeDomain = async (
  database: Database,
  domain: string
): Promise<RemoveDomainResult> => {
  if (getEnvDomainKind(domain)) return { type: 'locked' }
  const existing = await database.getServedDomain({ domain })
  if (!existing) return { type: 'not-found' }
  if (existing.status === 'on') return { type: 'on' }
  // The same match turning the domain off refuses: a handle on the domain, or
  // an id host on it (a renamed actor's id never changes).
  const actors = await database.getLocalActorsOnDomain({ domain })
  if (actors.length > 0) return { type: 'has-profiles', actors }
  // The domain's own rules and announcements go with it, in one transaction;
  // nothing could show them any more.
  await database.deleteServedDomainWithScopes({ domain })
  await refreshServedDomainsAfterWrite(database)
  invalidateDomainIdentityCache(database)
  return { type: 'removed' }
}
