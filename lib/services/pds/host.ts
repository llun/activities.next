import {
  type BlueskyPdsConfig,
  type BlueskyPdsDomainConfig,
  getPdsConfig,
  getPdsDomainForHostname,
  isPdsGatewayConfigured
} from '@/lib/config/blueskyPds'
import { ACTIVITIES_HOST, FORWARDED_HOST } from '@/lib/constants'
import type { Database } from '@/lib/database/types'
import {
  createLocalDomainMatcher,
  getLocalDomainMatcher
} from '@/lib/services/domains/localDomains'
import {
  getServedHostConfig,
  isServedDomainSnapshotFresh
} from '@/lib/services/domains/servedDomainSnapshot'
import { getHeaderValue } from '@/lib/utils/getHeaderValue'
import {
  HOST_HEADER_NAMES,
  type HostHeaders,
  getHostHeaderValue,
  getServedAuthority,
  getServedDomainRules,
  normalizeServedDomainChoice
} from '@/lib/utils/host'
import { logger } from '@/lib/utils/logger'

import { getEffectivePdsRepoStatus } from './effectiveStatus'
import { hasValidPdsGatewayProof } from './gateway'

const MAX_WARNED_COLLISION_KEYS = 256
const warnedCollisionKeys = new Set<string>()

export const stripHostPort = (authority: string): string => {
  if (authority.startsWith('[')) {
    const match = authority.match(/^(\[[^\]]+\])(?::\d+)?$/)
    return match ? match[1] : authority
  }
  return authority.replace(/:\d+$/, '')
}

const isConfiguredPdsHostname = (
  hostname: string,
  config: BlueskyPdsConfig
): boolean => {
  const targetHost = stripHostPort(hostname)
  return Object.values(config).some((entry) => {
    const normalized = normalizeServedDomainChoice(entry.hostname)
    return normalized !== null && stripHostPort(normalized) === targetHost
  })
}

const isServedDomainHostname = (
  hostname: string,
  servedHostConfig: ReturnType<typeof getServedHostConfig>
): boolean => {
  const targetHost = stripHostPort(hostname)
  return getServedDomainRules(servedHostConfig).some((rule) => {
    const authority = getServedAuthority(rule)
    return authority !== null && stripHostPort(authority) === targetHost
  })
}

/**
 * Extracts the raw request host using the same header precedence and
 * normalization as `getDomainCheckRequestHost` (`x-activity-next-host`,
 * `x-forwarded-host`, `host`) without falling back to the primary host.
 *
 * Returns `null` when no valid host header is present.
 */
export const getPdsRequestHost = (headers: HostHeaders): string | null => {
  for (const name of HOST_HEADER_NAMES) {
    const value = getHostHeaderValue(headers, name)?.trim()
    if (!value) continue
    // A list (an appending proxy's X-Forwarded-Host) starts with whatever the
    // client sent, so the PDS refuses it rather than trusting its first entry.
    if (value.includes(',')) return null
    return normalizeServedDomainChoice(value)
  }
  return null
}

/**
 * Resolves the enabled Bluesky PDS domain configuration matching the exact raw
 * request hostname, or `null` when PDS is unconfigured, disabled, the request
 * arrived on any other host, the served-domain snapshot has not loaded yet or
 * is stale/errored, the hostname collides with a served domain of this
 * instance (`ACTIVITIES_HOST`, concrete `ACTIVITIES_TRUSTED_HOSTS`, or an
 * active `domains` row), `X-Activity-Next-Host` conflicts with a present
 * `X-Forwarded-Host`, or the raw `Host` header is present and cannot be
 * normalised or differs from the resolved PDS hostname while naming a served
 * domain of this instance or another configured PDS hostname. With
 * `ACTIVITIES_PDS_GATEWAY_SECRET` set, a hostname the raw `Host` does not name
 * also needs a valid `X-Activity-Next-Gateway` proof.
 */
export const getPdsDomainForRequest = (
  headers: HostHeaders,
  config: BlueskyPdsConfig | null = getPdsConfig(),
  servedHostConfig?: ReturnType<typeof getServedHostConfig>
): BlueskyPdsDomainConfig | null => {
  if (!config) return null
  const hostname = getPdsRequestHost(headers)
  if (!hostname) return null
  const matched = getPdsDomainForHostname(hostname, config)
  if (!matched) return null

  if (servedHostConfig === undefined && !isServedDomainSnapshotFresh()) {
    // Trigger a background refresh when a database is registered, while
    // failing closed until a fresh snapshot has been loaded.
    getServedHostConfig()
    return null
  }

  const effectiveServedHostConfig = servedHostConfig ?? getServedHostConfig()
  const isServedDomain = createLocalDomainMatcher(effectiveServedHostConfig)
  if (isServedDomain(hostname)) {
    const warningKey = `${matched.domain}:${hostname}`
    if (!warnedCollisionKeys.has(warningKey)) {
      if (warnedCollisionKeys.size >= MAX_WARNED_COLLISION_KEYS) {
        warnedCollisionKeys.clear()
      }
      warnedCollisionKeys.add(warningKey)
      logger.warn({
        domain: matched.domain,
        hostname,
        message:
          'Refusing Bluesky PDS request because the PDS hostname collides with a served domain of this instance'
      })
    }
    return null
  }

  // When the hostname came from X-Activity-Next-Host and X-Forwarded-Host is
  // also present, refuse unless X-Forwarded-Host normalises to the same
  // hostname (rejecting comma-separated lists and malformed values too). An
  // X-Forwarded-Host equal to the raw Host is Next's own default
  // (`x-forwarded-host ??= host`), not a proxy's, and the raw-Host check below
  // covers it.
  const activityNextHostValue = getHostHeaderValue(
    headers,
    ACTIVITIES_HOST
  )?.trim()
  if (activityNextHostValue) {
    const forwardedHostValue = getHeaderValue(headers, FORWARDED_HOST)?.trim()
    if (forwardedHostValue) {
      if (forwardedHostValue.includes(',')) return null
      const forwardedHost = normalizeServedDomainChoice(forwardedHostValue)
      const rawHostForForwarded = normalizeServedDomainChoice(
        getHeaderValue(headers, 'host')?.trim() ?? ''
      )
      if (
        !forwardedHost ||
        (forwardedHost !== hostname && forwardedHost !== rawHostForForwarded)
      ) {
        return null
      }
    }
  }

  // Stop a client-sent single X-Forwarded-Host (or X-Activity-Next-Host) on a
  // served domain or another configured PDS hostname behind a Host-preserving
  // proxy: when raw Host is present, fail closed if it cannot be normalised
  // (or is a comma list) or if it differs from the resolved PDS hostname and
  // names a served domain of this instance or another configured PDS hostname.
  const rawHostValue = getHeaderValue(headers, 'host')?.trim()
  if (rawHostValue) {
    if (rawHostValue.includes(',')) return null
    const rawHost = normalizeServedDomainChoice(rawHostValue)
    if (!rawHost) return null
    if (
      rawHost !== hostname &&
      (isServedDomainHostname(rawHost, effectiveServedHostConfig) ||
        isConfiguredPdsHostname(rawHost, config))
    ) {
      return null
    }
  }

  // Behind the PDS gateway every PDS request comes through it, so without its
  // proof this is a direct call to the app's own origin, refused as an unknown
  // host. That holds even for a raw Host naming the PDS host: the gateway
  // always rewrites Host, so nothing legitimate arrives that way, and a future
  // domain mapping or load balancer must not quietly open the origin.
  if (isPdsGatewayConfigured() && !hasValidPdsGatewayProof(headers)) {
    return null
  }

  return matched
}

export const resetPdsHostCollisionWarningsForTests = (): void => {
  warnedCollisionKeys.clear()
}

/**
 * Whether a `<username>.<PDS hostname>` handle names a served domain of this
 * instance or another configured PDS hostname. Such a handle is never offered,
 * accepted or answered: the name belongs to the other host.
 */
export const isReservedPdsSubdomainHandle = (
  handle: string,
  isServedDomain: (host: string) => boolean,
  config: BlueskyPdsConfig
): boolean => isServedDomain(handle) || isConfiguredPdsHostname(handle, config)

/**
 * Whether `hostname` (port stripped, any case) is a configured PDS hostname or
 * below one, enabled or not.
 */
export const isAtOrBelowPdsHostname = (
  hostname: string,
  config: BlueskyPdsConfig
): boolean => {
  const target = stripHostPort(hostname).toLowerCase()
  return Object.values(config).some((entry) => {
    const pdsHost = stripHostPort(entry.hostname).toLowerCase()
    return target === pdsHost || target.endsWith(`.${pdsHost}`)
  })
}

/**
 * Whether this server is the handle authority for `hostname` as a PDS name: at
 * or below a configured PDS hostname, except a PDS hostname that is itself a
 * served domain (a misconfiguration the PDS refuses), which stays a served
 * domain so its own atproto-did keeps answering.
 */
export const isPdsAuthorityName = (
  hostname: string,
  config: BlueskyPdsConfig,
  isServedDomain: (host: string) => boolean
): boolean =>
  isAtOrBelowPdsHostname(hostname, config) &&
  !(isConfiguredPdsHostname(hostname, config) && isServedDomain(hostname))

/**
 * When `hostname` (any case) is `<username>.<PDS hostname>` for an enabled PDS
 * domain, returns the username, the served domain it belongs to and the
 * handle, lower-cased. A handle that names a served domain or another
 * configured PDS hostname answers null, and so does any handle until the
 * served-domain snapshot is fresh (fail closed, as `getPdsDomainForRequest`).
 */
export const parsePdsSubdomainHandle = (
  hostname: string,
  config: BlueskyPdsConfig,
  servedHostConfig?: ReturnType<typeof getServedHostConfig>
): { username: string; domain: string; handle: string } | null => {
  hostname = hostname.toLowerCase()
  for (const entry of Object.values(config)) {
    if (!entry.enabled) continue
    const pdsHost = stripHostPort(entry.hostname).toLowerCase()
    if (hostname === pdsHost || !hostname.endsWith(`.${pdsHost}`)) continue
    const username = hostname.slice(0, -(pdsHost.length + 1))
    // A handle's first label is one DNS label; a deeper name is not one of ours.
    if (!username || username.includes('.')) continue
    if (servedHostConfig === undefined && !isServedDomainSnapshotFresh()) {
      getServedHostConfig()
      return null
    }
    const isServedDomain = createLocalDomainMatcher(
      servedHostConfig ?? getServedHostConfig()
    )
    if (isReservedPdsSubdomainHandle(hostname, isServedDomain, config)) {
      return null
    }
    return { username, domain: entry.domain, handle: hostname }
  }
  return null
}

/**
 * Which DID this server answers for `handle` (any case), the one rule
 * `/.well-known/atproto-did` and `com.atproto.identity.resolveHandle` share:
 * the live hosted repo holding it, while its effective status is `active`,
 * when the name is at or below a PDS hostname (`isPdsAuthorityName`) only as
 * a `parsePdsSubdomainHandle` handle, a served domain only while the repo's
 * actor may hold it, any other name (a custom domain) always. While the
 * served-domain snapshot is not fresh every other name counts as a served
 * domain, so the holder check always runs.
 *
 * `{ did: null }` when this server is the authority for the name (at or below
 * a PDS hostname, or a served domain its holder may hold) and answers nothing;
 * null when the name is not this server's to answer (a served domain no repo
 * here may hold, a custom domain whose repo is not active).
 */
export const getHostedHandleAnswer = async (
  database: Database,
  rawHandle: string,
  config: BlueskyPdsConfig | null = getPdsConfig()
): Promise<{ did: string | null } | null> => {
  const handle = rawHandle.toLowerCase()
  const isServedDomain = await getLocalDomainMatcher(database)
  const pdsName =
    config !== null && isPdsAuthorityName(handle, config, isServedDomain)
  if (pdsName && !parsePdsSubdomainHandle(handle, config)) return { did: null }
  const servedDomain =
    !pdsName && (!isServedDomainSnapshotFresh() || isServedDomain(handle))

  const repo = await database.getPdsRepoByHandle({ handle })
  if (!repo) return pdsName ? { did: null } : null
  if (
    servedDomain &&
    // Judged by the repo's hosting profile (blueskyAccount/owner.ts).
    !(await database.isEligibleInstanceHandleHolder({
      actorId: repo.actorId,
      host: handle
    }))
  ) {
    return null
  }
  if ((await getEffectivePdsRepoStatus(database, repo)) === 'active') {
    return { did: repo.did }
  }
  return pdsName || servedDomain ? { did: null } : null
}

/**
 * The PDS a hosted account's repo is served from, `https://<PDS hostname>` as
 * its DID document names it, or null when its domain has no PDS configured.
 */
export const getHostedPdsUrl = (repo: { domain: string }): string | null => {
  const hostname = getPdsConfig()?.[repo.domain]?.hostname
  return hostname ? `https://${hostname}` : null
}
