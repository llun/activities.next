import { z } from 'zod'

import { normalizeServedDomainChoice } from '@/lib/utils/host'
import { logger } from '@/lib/utils/logger'
import { normalizeEmail } from '@/lib/utils/normalizeEmail'

export const DEFAULT_BLUESKY_PDS_RELAYS = ['https://bsky.network'] as const

const RawBlueskyPdsDomainConfig = z.object({
  enabled: z.boolean().default(false),
  hostname: z.string().min(1),
  allowEmails: z.string().array().default([]),
  allowActors: z.string().array().default([]),
  relays: z.string().array().optional(),
  clientSignIn: z.boolean().default(false),
  oauth: z.boolean().default(false),
  // Read on its own (parsePdsSpacesConfig): a bad value turns Spaces off for
  // the domain and keeps the rest of the entry.
  spaces: z.unknown().optional()
})

const RawBlueskyPdsSpacesConfig = z.object({
  enabled: z.boolean().default(false),
  allowDids: z.unknown().array().default([])
})

/**
 * atproto Spaces on a domain's PDS: off unless `enabled`, and then only for
 * the accounts whose DID is in `allowDids` (exact match; empty allows
 * nobody).
 */
export const BlueskyPdsSpacesConfig = z.object({
  enabled: z.boolean(),
  allowDids: z.string().array()
})
export type BlueskyPdsSpacesConfig = z.infer<typeof BlueskyPdsSpacesConfig>

export const BlueskyPdsDomainConfig = z.object({
  domain: z.string(),
  enabled: z.boolean(),
  hostname: z.string(),
  did: z.string(),
  allowEmails: z.string().array(),
  allowActors: z.string().array(),
  relays: z.string().array(),
  clientSignIn: z.boolean(),
  oauth: z.boolean(),
  spaces: BlueskyPdsSpacesConfig
})
export type BlueskyPdsDomainConfig = z.infer<typeof BlueskyPdsDomainConfig>

export const BlueskyPdsConfig = z.record(z.string(), BlueskyPdsDomainConfig)
export type BlueskyPdsConfig = z.infer<typeof BlueskyPdsConfig>

export const normalizePdsRelayUrl = (value: string): string | null => {
  const trimmed = value.trim()
  if (!trimmed) return null
  if (trimmed.includes('@') || trimmed.includes('?') || trimmed.includes('#')) {
    return null
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:') return null
  if (parsed.username !== '' || parsed.password !== '') return null
  if (parsed.pathname !== '/' && parsed.pathname !== '') return null
  if (parsed.search !== '' || parsed.hash !== '') return null
  return parsed.origin
}

const normalizeActorHandle = (value: string): string =>
  value.trim().replace(/^@/, '').toLowerCase()

/**
 * The `did:web` a PDS hostname answers as: `did:web:<hostname>`, with a port's
 * colon percent-encoded (`pds.example:8443` → `did:web:pds.example%3A8443`).
 */
export const toWebDid = (hostname: string): string =>
  `did:web:${hostname.replace(/:/g, '%3A')}`

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// The atproto DID syntax (`@atproto/syntax`'s `isValidDid`), kept here so the
// config module stays free of ESM-only packages.
const DID_PATTERN = /^did:[a-z]+:[a-zA-Z0-9._:%-]*[a-zA-Z0-9._-]$/
const DID_MAX_LENGTH = 2048

const SPACES_OFF: BlueskyPdsSpacesConfig = { enabled: false, allowDids: [] }

/**
 * A domain entry's `spaces` value. Missing is off; a malformed value warns and
 * is off too, without touching the rest of the entry, so a typo here never
 * takes the public PDS down. A value in `allowDids` that is not a DID is
 * dropped with a warning (its value is not logged).
 */
const parsePdsSpacesConfig = (
  domain: string,
  raw: unknown
): BlueskyPdsSpacesConfig => {
  if (raw === undefined) return SPACES_OFF
  const result = RawBlueskyPdsSpacesConfig.safeParse(raw)
  if (!result.success) {
    logger.warn({
      domain,
      message:
        'ACTIVITIES_BLUESKY_PDS has an invalid spaces value; Spaces are off for this domain'
    })
    return SPACES_OFF
  }
  const allowDids = result.data.allowDids.filter(
    (value): value is string =>
      typeof value === 'string' &&
      value.length <= DID_MAX_LENGTH &&
      DID_PATTERN.test(value)
  )
  if (allowDids.length !== result.data.allowDids.length) {
    logger.warn({
      domain,
      message:
        'ACTIVITIES_BLUESKY_PDS spaces.allowDids has a value that is not a DID; it is ignored'
    })
  }
  return {
    enabled: result.data.enabled,
    allowDids: Array.from(new Set(allowDids))
  }
}

/**
 * Whether `did` may use Spaces on `pdsDomain`: the domain's `spaces` switch is
 * on and lists the DID exactly. It does not check the domain's other gates
 * (`oauth`, client sign-in), which the XRPC dispatch checks first.
 */
export const isPdsSpacesAllowedDid = (
  pdsDomain: Pick<BlueskyPdsDomainConfig, 'spaces'>,
  did: string
): boolean =>
  pdsDomain.spaces.enabled && pdsDomain.spaces.allowDids.includes(did)

const parseBlueskyPdsConfig = (
  raw: string | undefined
): BlueskyPdsConfig | null => {
  if (!raw) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    logger.warn({
      message:
        'ACTIVITIES_BLUESKY_PDS must be a JSON object keyed by served domain; Bluesky PDS will be disabled'
    })
    return null
  }

  if (!isPlainObject(parsed)) {
    logger.warn({
      message:
        'ACTIVITIES_BLUESKY_PDS must be a JSON object keyed by served domain; Bluesky PDS will be disabled'
    })
    return null
  }

  const normalizedEntries = new Map<string, BlueskyPdsDomainConfig>()
  for (const [rawDomain, rawEntry] of Object.entries(parsed)) {
    const domain = normalizeServedDomainChoice(rawDomain)
    if (!domain) {
      logger.warn({
        message:
          'ACTIVITIES_BLUESKY_PDS contains an invalid served domain key; Bluesky PDS will be disabled'
      })
      return null
    }
    if (normalizedEntries.has(domain)) {
      logger.warn({
        domain,
        message:
          'ACTIVITIES_BLUESKY_PDS contains duplicate served domain keys; Bluesky PDS will be disabled'
      })
      return null
    }

    const entryResult = RawBlueskyPdsDomainConfig.safeParse(rawEntry)
    if (!entryResult.success) {
      logger.warn({
        domain,
        message:
          'ACTIVITIES_BLUESKY_PDS has an invalid domain entry; Bluesky PDS will be disabled'
      })
      return null
    }

    const hostname = normalizeServedDomainChoice(entryResult.data.hostname)
    if (!hostname) {
      logger.warn({
        domain,
        message:
          'ACTIVITIES_BLUESKY_PDS has an invalid PDS hostname; Bluesky PDS will be disabled'
      })
      return null
    }

    const rawRelays = entryResult.data.relays
    let relays: string[]
    if (rawRelays === undefined) {
      relays = [...DEFAULT_BLUESKY_PDS_RELAYS]
    } else {
      const normalizedRelays: string[] = []
      for (const rawRelay of rawRelays) {
        const normalizedRelay = normalizePdsRelayUrl(rawRelay)
        if (!normalizedRelay) {
          logger.warn({
            domain,
            message:
              'ACTIVITIES_BLUESKY_PDS has an invalid relay URL; Bluesky PDS will be disabled'
          })
          return null
        }
        normalizedRelays.push(normalizedRelay)
      }
      relays = Array.from(new Set(normalizedRelays))
    }

    normalizedEntries.set(domain, {
      domain,
      enabled: entryResult.data.enabled,
      hostname,
      did: toWebDid(hostname),
      allowEmails: Array.from(
        new Set(
          entryResult.data.allowEmails.map(normalizeEmail).filter(Boolean)
        )
      ),
      allowActors: Array.from(
        new Set(
          entryResult.data.allowActors.map(normalizeActorHandle).filter(Boolean)
        )
      ),
      relays,
      clientSignIn: entryResult.data.clientSignIn,
      oauth: entryResult.data.oauth,
      spaces: parsePdsSpacesConfig(domain, entryResult.data.spaces)
    })
  }

  const domainKeys = new Set(normalizedEntries.keys())
  const hostnameCounts = new Map<string, number>()
  for (const entry of normalizedEntries.values()) {
    hostnameCounts.set(
      entry.hostname,
      (hostnameCounts.get(entry.hostname) ?? 0) + 1
    )
  }

  const result: BlueskyPdsConfig = {}
  for (const [domain, entry] of normalizedEntries.entries()) {
    if (domainKeys.has(entry.hostname)) {
      logger.warn({
        domain,
        hostname: entry.hostname,
        message:
          'ACTIVITIES_BLUESKY_PDS hostname cannot match a served domain key; dropping domain'
      })
      continue
    }
    if ((hostnameCounts.get(entry.hostname) ?? 0) > 1) {
      logger.warn({
        domain,
        hostname: entry.hostname,
        message:
          'ACTIVITIES_BLUESKY_PDS hostname is duplicated across domains; dropping domain'
      })
      continue
    }
    result[domain] = entry
  }

  if (Object.keys(result).length === 0) return null
  return result
}

let cachedRaw: string | undefined
let hasCachedValue = false
let cachedConfig: BlueskyPdsConfig | null = null

export const getPdsConfig = (): BlueskyPdsConfig | null => {
  const raw = process.env.ACTIVITIES_BLUESKY_PDS?.trim()
  if (hasCachedValue && raw === cachedRaw) {
    return cachedConfig
  }
  const parsed = parseBlueskyPdsConfig(raw)
  cachedRaw = raw
  hasCachedValue = true
  cachedConfig = parsed
  return parsed
}

/**
 * Whether `did` may use Spaces on the served `domain` now
 * (`isPdsSpacesAllowedDid` on the domain's entry; false without one, or when
 * the domain's PDS is off).
 */
export const isPdsSpacesAllowedOnDomain = (
  domain: string,
  did: string
): boolean => {
  const normalized = normalizeServedDomainChoice(domain)
  const entry = normalized ? getPdsConfig()?.[normalized] : undefined
  return entry?.enabled ? isPdsSpacesAllowedDid(entry, did) : false
}

export const getBlueskyPdsConfig = (): {
  blueskyPds: BlueskyPdsConfig
} | null => {
  const blueskyPds = getPdsConfig()
  return blueskyPds ? { blueskyPds } : null
}

export const getPdsDomainForHostname = (
  hostname: string | null | undefined,
  config: BlueskyPdsConfig | null = getPdsConfig()
): BlueskyPdsDomainConfig | null => {
  if (!config || !hostname) return null
  const normalizedHostname = normalizeServedDomainChoice(hostname)
  if (!normalizedHostname) return null

  for (const entry of Object.values(config)) {
    if (entry.enabled && entry.hostname === normalizedHostname) {
      return entry
    }
  }
  return null
}

/**
 * Whether an email or `username@domain` profile is on an allowlist. Empty
 * lists allow nobody.
 */
export const matchesPdsAllowList = ({
  email,
  actorUsernameAtDomain,
  allowEmails,
  allowActors
}: {
  email?: string | null
  actorUsernameAtDomain?: string | null
  allowEmails: readonly string[]
  allowActors: readonly string[]
}): boolean => {
  if (email) {
    const normalizedEmail = normalizeEmail(email)
    if (normalizedEmail && allowEmails.includes(normalizedEmail)) {
      return true
    }
  }

  if (actorUsernameAtDomain) {
    const normalizedActor = normalizeActorHandle(actorUsernameAtDomain)
    if (normalizedActor && allowActors.includes(normalizedActor)) {
      return true
    }
  }

  return false
}

export const isPdsAllowed = ({
  email,
  actorUsernameAtDomain,
  domain,
  config = getPdsConfig()
}: {
  email?: string | null
  actorUsernameAtDomain?: string | null
  domain: string
  config?: BlueskyPdsConfig | null
}): boolean => {
  if (!config) return false
  const normalizedDomain = normalizeServedDomainChoice(domain)
  if (!normalizedDomain) return false

  const entry = config[normalizedDomain]
  if (!entry || !entry.enabled) return false

  return matchesPdsAllowList({
    email,
    actorUsernameAtDomain,
    allowEmails: entry.allowEmails,
    allowActors: entry.allowActors
  })
}

/** Default PLC directory the embedded PDS submits `did:plc` operations to. */
export const DEFAULT_PLC_DIRECTORY_URL = 'https://plc.directory'

const PDS_ROTATION_KEY_PATTERN = /^[0-9a-fA-F]{64}$/

let cachedRotationKeyRaw: string | undefined
let hasCachedRotationKey = false
let cachedRotationKey: string | null = null
let didWarnAboutRotationKey = false

/**
 * The instance-wide secp256k1 private key that signs `did:plc` operations for
 * hosted Bluesky accounts, as 64 lowercase hex characters, or `null` when it is
 * unset or invalid. The value is a secret: it is never logged, and the warning
 * for an invalid value names the variable only.
 */
export const getPdsRotationKeyHex = (): string | null => {
  const raw = process.env.ACTIVITIES_BLUESKY_PDS_ROTATION_KEY?.trim()
  if (hasCachedRotationKey && raw === cachedRotationKeyRaw) {
    return cachedRotationKey
  }
  cachedRotationKeyRaw = raw
  hasCachedRotationKey = true

  if (!raw) {
    cachedRotationKey = null
    return null
  }

  if (!PDS_ROTATION_KEY_PATTERN.test(raw)) {
    if (!didWarnAboutRotationKey) {
      didWarnAboutRotationKey = true
      logger.warn({
        message:
          'ACTIVITIES_BLUESKY_PDS_ROTATION_KEY must be a 64-character hex secp256k1 private key; hosted Bluesky accounts will be refused'
      })
    }
    cachedRotationKey = null
    return null
  }

  cachedRotationKey = raw.toLowerCase()
  return cachedRotationKey
}

const PDS_GATEWAY_SECRET_MIN_LENGTH = 32

let cachedGatewaySecretRaw: string | undefined
let hasCachedGatewaySecret = false
let cachedGatewaySecret: string | null = null
let didWarnAboutGatewaySecret = false

/**
 * Whether `ACTIVITIES_PDS_GATEWAY_SECRET` is set at all, valid or not. Set, a
 * PDS host the raw `Host` header does not name is handled only with a valid
 * gateway proof, so an invalid value refuses those requests rather than
 * reopening the direct-origin path. Unset, PDS requests are handled as they
 * arrive (self-hosted, single process).
 */
// Set at all, even blank: a blank or short value refuses forwarded requests
// (getPdsGatewaySecret is null) rather than reopening the direct origin.
export const isPdsGatewayConfigured = (): boolean =>
  process.env.ACTIVITIES_PDS_GATEWAY_SECRET !== undefined

/**
 * The secret the PDS gateway (the PDS process's reverse proxy) sends in
 * `X-Activity-Next-Gateway` when it forwards a PDS request to this app, or
 * `null` when it is unset or shorter than 32 characters. The value is a
 * secret: it is never logged, and the warning for an invalid value names the
 * variable only.
 */
export const getPdsGatewaySecret = (): string | null => {
  const raw = process.env.ACTIVITIES_PDS_GATEWAY_SECRET?.trim()
  if (hasCachedGatewaySecret && raw === cachedGatewaySecretRaw) {
    return cachedGatewaySecret
  }
  cachedGatewaySecretRaw = raw
  hasCachedGatewaySecret = true

  if (!raw) {
    // Set but blank: refuse forwarded requests, and say so once.
    if (
      process.env.ACTIVITIES_PDS_GATEWAY_SECRET !== undefined &&
      !didWarnAboutGatewaySecret
    ) {
      didWarnAboutGatewaySecret = true
      logger.warn({
        message:
          'ACTIVITIES_PDS_GATEWAY_SECRET is set but blank; forwarded Bluesky PDS requests will be refused'
      })
    }
    cachedGatewaySecret = null
    return null
  }

  if (raw.length < PDS_GATEWAY_SECRET_MIN_LENGTH) {
    if (!didWarnAboutGatewaySecret) {
      didWarnAboutGatewaySecret = true
      logger.warn({
        message: `ACTIVITIES_PDS_GATEWAY_SECRET must be at least ${PDS_GATEWAY_SECRET_MIN_LENGTH} characters; forwarded Bluesky PDS requests will be refused`
      })
    }
    cachedGatewaySecret = null
    return null
  }

  cachedGatewaySecret = raw
  return cachedGatewaySecret
}

const normalizeHttpsOrigin = (value: string): string | null => {
  const trimmed = value.trim()
  if (!trimmed) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:') return null
  if (parsed.username !== '' || parsed.password !== '') return null
  if (parsed.pathname !== '/' && parsed.pathname !== '') return null
  if (parsed.search !== '' || parsed.hash !== '') return null
  return parsed.origin
}

let cachedPlcDirectoryRaw: string | undefined
let hasCachedPlcDirectory = false
let cachedPlcDirectoryUrl = DEFAULT_PLC_DIRECTORY_URL
let didWarnAboutPlcDirectory = false

/**
 * The PLC directory the embedded PDS submits `did:plc` operations to. An
 * unset value uses `DEFAULT_PLC_DIRECTORY_URL`; an invalid value (not an https
 * origin with no path, query, fragment or credentials) logs one warning and
 * falls back to the default.
 */
export const getPlcDirectoryUrl = (): string => {
  const raw = process.env.ACTIVITIES_BLUESKY_PLC_DIRECTORY_URL?.trim()
  if (hasCachedPlcDirectory && raw === cachedPlcDirectoryRaw) {
    return cachedPlcDirectoryUrl
  }
  cachedPlcDirectoryRaw = raw
  hasCachedPlcDirectory = true

  if (!raw) {
    cachedPlcDirectoryUrl = DEFAULT_PLC_DIRECTORY_URL
    return cachedPlcDirectoryUrl
  }

  const normalized = normalizeHttpsOrigin(raw)
  if (!normalized) {
    if (!didWarnAboutPlcDirectory) {
      didWarnAboutPlcDirectory = true
      logger.warn({
        message: `ACTIVITIES_BLUESKY_PLC_DIRECTORY_URL must be an https origin with no path, query, fragment or credentials; using ${DEFAULT_PLC_DIRECTORY_URL}`
      })
    }
    cachedPlcDirectoryUrl = DEFAULT_PLC_DIRECTORY_URL
    return cachedPlcDirectoryUrl
  }

  cachedPlcDirectoryUrl = normalized
  return cachedPlcDirectoryUrl
}

/** Bluesky's AppView, which hosted accounts read timelines and views from. */
export const DEFAULT_BLUESKY_APPVIEW_URL = 'https://api.bsky.app'
/** The AppView's service reference, `<did>#<service id>`. */
export const DEFAULT_BLUESKY_APPVIEW_DID = 'did:web:api.bsky.app#bsky_appview'

// A DID with an optional `#service` fragment.
const SERVICE_DID_PATTERN =
  /^did:[a-z]+:[a-zA-Z0-9._:%-]*[a-zA-Z0-9._-](#[a-zA-Z0-9._~-]+)?$/

const warnedAppViewVariables = new Set<string>()
const warnAppViewOnce = (name: string, message: string) => {
  if (warnedAppViewVariables.has(name)) return
  warnedAppViewVariables.add(name)
  logger.warn({ message })
}

// An https origin from `name`: unset uses `fallback`; an invalid value (not an
// https origin with no path, query, fragment or credentials) warns once and
// uses `fallback`.
const readServiceOrigin = (name: string, fallback: string): string => {
  const raw = process.env[name]?.trim()
  if (!raw) return fallback
  const normalized = normalizeHttpsOrigin(raw)
  if (normalized) return normalized
  warnAppViewOnce(
    name,
    `${name} must be an https origin with no path, query, fragment or credentials; using ${fallback}`
  )
  return fallback
}

// A service DID with an optional `#service` fragment from `name`: unset uses
// `fallback` (warning once when its URL `urlName` is overridden, since that
// service would refuse tokens addressed to the default); an invalid value
// warns once and uses `fallback`.
const readServiceDid = (
  name: string,
  fallback: string,
  urlName?: string
): string => {
  const raw = process.env[name]?.trim()
  if (!raw) {
    if (urlName && process.env[urlName]?.trim()) {
      warnAppViewOnce(
        `${name} unset`,
        `${urlName} is set but ${name} is not; service-auth tokens are addressed to ${fallback}. Set both together.`
      )
    }
    return fallback
  }
  if (raw.length <= 2048 && SERVICE_DID_PATTERN.test(raw)) return raw
  warnAppViewOnce(
    name,
    `${name} must be a DID with an optional #service fragment; using ${fallback}`
  )
  return fallback
}

/**
 * The AppView a hosted account's `app.bsky.*` calls go to. An unset value uses
 * `DEFAULT_BLUESKY_APPVIEW_URL`; an invalid one (not an https origin with no
 * path, query, fragment or credentials) warns once and uses the default.
 */
export const getBlueskyAppViewUrl = (): string =>
  readServiceOrigin(
    'ACTIVITIES_BLUESKY_APPVIEW_URL',
    DEFAULT_BLUESKY_APPVIEW_URL
  )

/**
 * The AppView's service DID, as `<did>#<service id>`, that service-auth
 * tokens for hosted accounts are addressed to. An unset value uses
 * `DEFAULT_BLUESKY_APPVIEW_DID`; an invalid one warns once and uses the
 * default.
 */
export const getBlueskyAppViewDid = (): string =>
  readServiceDid(
    'ACTIVITIES_BLUESKY_APPVIEW_DID',
    DEFAULT_BLUESKY_APPVIEW_DID,
    'ACTIVITIES_BLUESKY_APPVIEW_URL'
  )

/** Bluesky's chat service, which direct messages (`chat.bsky.*`) go to. */
export const DEFAULT_BLUESKY_CHAT_URL = 'https://api.bsky.chat'
export const DEFAULT_BLUESKY_CHAT_DID = 'did:web:api.bsky.chat#bsky_chat'
/** Bluesky's moderation service, which `createReport` goes to. */
export const DEFAULT_BLUESKY_MODERATION_URL = 'https://mod.bsky.app'
export const DEFAULT_BLUESKY_MODERATION_DID =
  'did:plc:ar7c4by46qjdydhdevvrndac#atproto_labeler'
/** Bluesky's video service, which apps upload videos to with service auth. */
export const DEFAULT_BLUESKY_VIDEO_DID = 'did:web:video.bsky.app'

/** The chat service origin Bluesky apps' `chat.bsky.*` calls are proxied to. */
export const getBlueskyChatUrl = (): string =>
  readServiceOrigin('ACTIVITIES_BLUESKY_CHAT_URL', DEFAULT_BLUESKY_CHAT_URL)

/** The chat service's DID, `<did>#<service id>`. */
export const getBlueskyChatDid = (): string =>
  readServiceDid(
    'ACTIVITIES_BLUESKY_CHAT_DID',
    DEFAULT_BLUESKY_CHAT_DID,
    'ACTIVITIES_BLUESKY_CHAT_URL'
  )

/** The moderation service origin `com.atproto.moderation.createReport` goes to. */
export const getBlueskyModerationUrl = (): string =>
  readServiceOrigin(
    'ACTIVITIES_BLUESKY_MODERATION_URL',
    DEFAULT_BLUESKY_MODERATION_URL
  )

/** The moderation service's DID, `<did>#<service id>`. */
export const getBlueskyModerationDid = (): string =>
  readServiceDid(
    'ACTIVITIES_BLUESKY_MODERATION_DID',
    DEFAULT_BLUESKY_MODERATION_DID,
    'ACTIVITIES_BLUESKY_MODERATION_URL'
  )

/** The video service's DID, an allowed `aud` of `getServiceAuth`. */
export const getBlueskyVideoDid = (): string =>
  // Never fetched, so it has no URL to pair with.
  readServiceDid('ACTIVITIES_BLUESKY_VIDEO_DID', DEFAULT_BLUESKY_VIDEO_DID)

export type PdsSessionKeys = {
  /** Signs new session tokens. */
  current: { kid: string; key: Buffer }
  /** Every key a session token may be verified with, by `kid`, current included. */
  all: Map<string, Buffer>
}

const PdsSessionKeysSchema = z
  .array(
    z.object({
      kid: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/),
      secret: z
        .string()
        .regex(/^[A-Za-z0-9+/]+={0,2}$/)
        .transform((value) => Buffer.from(value, 'base64'))
        .refine((key) => key.length >= 32)
    })
  )
  .min(1)
  .refine((keys) => new Set(keys.map((key) => key.kid)).size === keys.length)

let cachedSessionKeysRaw: string | undefined
let hasCachedSessionKeys = false
let cachedSessionKeys: PdsSessionKeys | null = null
let didWarnAboutSessionKeys = false

/**
 * The HMAC keys that sign hosted accounts' app session tokens, from
 * `ACTIVITIES_BLUESKY_PDS_SESSION_KEYS`: a JSON array of `{ kid, secret }`
 * with a base64 secret of at least 32 bytes. The first entry signs; the rest
 * still verify, so keys rotate without signing everyone out. `null` when unset
 * or invalid, and app sign-in is then unavailable. The secrets are never
 * logged; the warning for an invalid value names the variable only.
 */
export const getPdsSessionKeys = (): PdsSessionKeys | null => {
  const raw = process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS?.trim()
  if (hasCachedSessionKeys && raw === cachedSessionKeysRaw) {
    return cachedSessionKeys
  }
  cachedSessionKeysRaw = raw
  hasCachedSessionKeys = true
  cachedSessionKeys = null
  if (!raw) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    parsed = undefined
  }
  const result = PdsSessionKeysSchema.safeParse(parsed)
  if (!result.success) {
    if (!didWarnAboutSessionKeys) {
      didWarnAboutSessionKeys = true
      logger.warn({
        message:
          'ACTIVITIES_BLUESKY_PDS_SESSION_KEYS must be a JSON array of { kid, secret } with a base64 secret of at least 32 bytes; Bluesky app sign-in is unavailable'
      })
    }
    return null
  }

  const [first] = result.data
  cachedSessionKeys = {
    current: { kid: first.kid, key: first.secret },
    all: new Map(result.data.map(({ kid, secret }) => [kid, secret]))
  }
  return cachedSessionKeys
}
