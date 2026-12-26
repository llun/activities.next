import { headers } from 'next/headers'
import { cache } from 'react'

import { getConfig } from '@/lib/config'
import { getDatabase } from '@/lib/database'
import { Database } from '@/lib/database/types'
import { headerHost } from '@/lib/services/guards/headerHost'
import {
  type ServerSettingsView,
  getServerSettingsView
} from '@/lib/services/serverSettings'
import { normalizeServedDomainChoice } from '@/lib/utils/host'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { getEnvDomainKind, getEnvDomains } from './adminDomains'
import type { DomainFeature } from './domainFeatures'
import {
  type DomainOverrides,
  readDomainOverrides
} from './domainIdentityCache'
import {
  ensureServedDomainsFresh,
  getActiveServedDomainNames
} from './servedDomainSnapshot'

/**
 * A terms of service or privacy policy, as the Markdown an admin wrote.
 * `updatedAt` is when it last changed (epoch ms), null when it comes from the
 * environment (an env pin has no date). `source` says whether the visited
 * domain set its own or uses the server's.
 */
export type PolicyDocument = {
  markdown: string
  updatedAt: number | null
  source: 'domain' | 'server'
}

/**
 * What a visitor to one served domain sees as "this server": its name,
 * description, contact email and policies. Every field falls back to the
 * server's own setting (Admin › Server settings) when the domain sets none.
 */
export type DomainIdentity = {
  // The normalised visited domain; the primary when the host names none.
  domain: string
  source: 'primary' | 'env' | 'database' | 'other'
  name: string
  // The server's own label for the installed app's icon; '' when there is none
  // or the domain has its own name (see `getDomainShortName`).
  shortName: string
  description: string
  // '' when there is none.
  contactEmail: string
  // The address mail for this domain is sent from; null uses
  // ACTIVITIES_EMAIL_FROM's.
  emailFromAddress: string | null
  // A paid domain (`signupPlan`) names only its own contact, never the
  // server's.
  isPaid: boolean
  // null when no document is set (blank counts as none).
  termsOfService: PolicyDocument | null
  privacyPolicy: PolicyDocument | null
  // The optional features this domain turns off (never on the primary, an off
  // domain or an unknown host). The effective switch is the server's AND not
  // listed here.
  disabledFeatures: DomainFeature[]
  // The domain's own settings could not be read: the rest is the server's.
  isUnresolved?: boolean
}

const serverPolicy = (
  view: ServerSettingsView,
  key: 'policies.termsOfService' | 'policies.privacyPolicy',
  markdown: string
): PolicyDocument | null =>
  markdown.trim()
    ? { markdown, updatedAt: view.updatedAt[key] ?? null, source: 'server' }
    : null

const serverIdentity = (
  view: ServerSettingsView,
  domain: string,
  source: DomainIdentity['source']
): DomainIdentity => ({
  domain,
  source,
  name: view.settings.instance.name,
  shortName: view.settings.instance.shortName,
  description: view.settings.instance.description,
  contactEmail: view.settings.instance.contactEmail,
  emailFromAddress: null,
  isPaid: false,
  termsOfService: serverPolicy(
    view,
    'policies.termsOfService',
    view.settings.policies.termsOfService
  ),
  privacyPolicy: serverPolicy(
    view,
    'policies.privacyPolicy',
    view.settings.policies.privacyPolicy
  ),
  disabledFeatures: []
})

// A domain's own policy wins while it has text; otherwise the server's.
const domainPolicy = (
  markdown: string | null,
  updatedAt: number | null,
  fallback: PolicyDocument | null
): PolicyDocument | null =>
  markdown?.trim() ? { markdown, updatedAt, source: 'domain' } : fallback

// Per field: the domain's own value when it sets one, else the server's.
const applyOverrides = (
  identity: DomainIdentity,
  overrides: DomainOverrides
): DomainIdentity => ({
  ...identity,
  name: overrides.name || identity.name,
  // The server's short name labels the server's name, never another one.
  shortName: overrides.name ? '' : identity.shortName,
  description: overrides.description || identity.description,
  contactEmail:
    overrides.contactEmail ||
    (overrides.signupPlan ? '' : identity.contactEmail),
  emailFromAddress: overrides.emailFromAddress,
  isPaid: overrides.signupPlan !== null,
  termsOfService: domainPolicy(
    overrides.termsOfService,
    overrides.termsOfServiceUpdatedAt,
    identity.termsOfService
  ),
  privacyPolicy: domainPolicy(
    overrides.privacyPolicy,
    overrides.privacyPolicyUpdatedAt,
    identity.privacyPolicy
  ),
  disabledFeatures: overrides.disabledFeatures
})

// The primary host from the config, for when the domain lists cannot be read.
const configuredHost = () => {
  try {
    return getConfig().host
  } catch {
    return ''
  }
}

/**
 * The identity of the domain `host` names. `host` must come from
 * `headerHost` (trust-filtered); anything it does not name falls back to the
 * primary.
 *
 * Each field is the domain's own override (Admin › Served domains) while its row is
 * usable, else the resolved server setting (Admin › Server settings: env → database
 * → default). Only an env domain (ACTIVITIES_TRUSTED_HOSTS) or an active row
 * in the served-domain snapshot can carry overrides; the primary, a wildcard
 * preview host and an off or removed domain use the server identity. Never
 * throws: a failed read logs and serves the server identity (from env +
 * defaults when the settings cannot be read either).
 */
export const resolveDomainIdentity = async (
  database: Database | null,
  host: string | null | undefined
): Promise<DomainIdentity> => {
  let domain = normalizeServedDomainChoice(host) ?? configuredHost()
  let source: DomainIdentity['source'] = 'other'
  try {
    await ensureServedDomainsFresh()
    const env = getEnvDomains()
    domain =
      normalizeServedDomainChoice(host) ?? env.primary ?? getConfig().host
    source =
      getEnvDomainKind(domain, env) ??
      (getActiveServedDomainNames().includes(domain) ? 'database' : 'other')
  } catch (error) {
    logger.error({
      message: 'Failed to resolve the visited domain',
      err: toLoggableError(error)
    })
  }

  let view: ServerSettingsView
  try {
    // Serves the last-known-good settings itself when the database fails.
    view = await getServerSettingsView(database)
  } catch (error) {
    logger.error({
      message: 'Failed to resolve the domain identity',
      err: toLoggableError(error)
    })
    view = await getServerSettingsView(null)
  }
  const identity = serverIdentity(view, domain, source)
  if (!database || (source !== 'env' && source !== 'database')) {
    return identity
  }

  try {
    const overrides = await readDomainOverrides(database, domain, source)
    return overrides ? applyOverrides(identity, overrides) : identity
  } catch (error) {
    logger.error({
      message: 'Failed to read the domain identity overrides',
      domain,
      err: toLoggableError(error)
    })
    // It may be a paid domain, which must not show the server's address.
    return {
      ...identity,
      contactEmail: '',
      isPaid: true,
      isUnresolved: true
    }
  }
}

/**
 * The identity of the domain the current page request arrived on, for server
 * components. Memoized per request; route handlers call
 * `resolveDomainIdentity` with their own request's `headerHost` instead.
 */
export const getVisitedDomainIdentity = cache(
  async (): Promise<DomainIdentity> => {
    // Refresh first: `headerHost` trusts the visited host from the snapshot.
    // The refresh may read the database, so it runs before `headers()`, which
    // is what tells a prerender to stop (the root layout's metadata calls this
    // on every page).
    await ensureServedDomainsFresh()
    const host = headerHost(await headers())
    return resolveDomainIdentity(getDatabase(), host)
  }
)

// Every admin domain write (identity, policies, status, remove) calls it.
export { invalidateDomainIdentityCache } from './domainIdentityCache'
