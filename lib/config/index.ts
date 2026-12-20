import fs from 'fs'
import memoize from 'lodash/memoize'
import { PHASE_PRODUCTION_BUILD } from 'next/dist/shared/lib/constants'
import path from 'path'
import { z } from 'zod'

import { logger } from '@/lib/utils/logger'
import { normalizeEmail } from '@/lib/utils/normalizeEmail'

import { AltTextConfig, getAltTextConfig } from './altText'
import { AuthConfig, getAuthConfig } from './auth'
import { getAuthSecretConfig } from './authSecret'
import { BlueskyConfig, getBlueskyConfig } from './bluesky'
import {
  BlueskyPdsConfig,
  type BlueskyPdsDomainConfig,
  getBlueskyPdsConfig,
  isPdsAllowed as matchPdsAllowed,
  getPdsDomainForHostname as matchPdsDomainForHostname,
  getPdsRotationKeyHex as readPdsRotationKeyHex,
  getPlcDirectoryUrl as readPlcDirectoryUrl
} from './blueskyPds'
import { type DatabaseConfig, getDatabaseConfig } from './database'
import {
  EmailConfig,
  UnsupportedEmailProviderError,
  getEmailConfig
} from './email'
import { FitnessRoutingConfig, getFitnessRoutingConfig } from './fitnessRouting'
import { FitnessStorageConfig, getFitnessStorageConfig } from './fitnessStorage'
import { GalleryLookupConfig, getGalleryConfig } from './gallery'
import { getHostConfigFromEnvironment } from './host'
import {
  type MaintenanceConfig,
  getMaintenanceConfig as readMaintenanceConfig
} from './maintenance'
import { MediaStorageConfig, getMediaStorageConfig } from './mediaStorage'
import { OpenTelemetryConfig, getOtelConfig } from './opentelemetry'
import {
  type PhotoEditorConfig,
  getPhotoEditorConfig as readPhotoEditorConfig
} from './photoEditor'
import { PushConfig, getPushConfig } from './push'
import { QueueConfig, getQueueConfig } from './queue'
import { RequestConfig, getRequestConfig } from './request'
import {
  SearchEmbeddingsConfig,
  getSearchEmbeddingsConfig
} from './searchEmbeddings'
import { TranslationConfig, getTranslationConfig } from './translation'
import { getEnvironmentList } from './utils'
import {
  type WebVitalsConfig,
  getWebVitalsConfig as readWebVitalsConfig
} from './webVitals'

const FederationMode = z.enum(['open', 'allowlist'])
export const MINIMUM_PRODUCTION_SECRET_LENGTH = 32
const IGNORED_CONFIG_FILE_NAME = 'config.json'

const Config = z.object({
  host: z.string(),
  serviceName: z.string().nullish(),
  serviceDescription: z.string().nullish(),
  languages: z.string().array().default(['en']),
  // Parsed and checked by getDatabaseConfig (lib/config/database.ts).
  database: z.custom<DatabaseConfig>(),
  queue: QueueConfig.optional(),
  push: PushConfig.optional(),
  // Normalized to lowercase once on load so the `allowEmails` gate is
  // case-insensitive without each call site having to re-normalize the config
  // side. Input emails are normalized at their entry points too. See
  // `lib/utils/normalizeEmail.ts` and `isEmailAllowed`.
  allowEmails: z
    .string()
    .array()
    .transform((emails) => emails.map(normalizeEmail)),
  registrationOpen: z.boolean().default(true),
  secretPhase: z.string(),
  allowMediaDomains: z.string().array().optional(),
  allowActorDomains: z.string().array().optional(),
  trustedHosts: z.string().array().optional(),
  trustProxyIpHeaders: z.boolean().default(false),
  federationMode: FederationMode.default('open'),
  auth: AuthConfig.optional(),
  email: EmailConfig.optional(),
  mediaStorage: MediaStorageConfig.optional(),
  fitnessStorage: FitnessStorageConfig.optional(),
  openTelemetry: OpenTelemetryConfig.optional(),
  request: RequestConfig.optional(),
  translation: TranslationConfig.optional(),
  searchEmbeddings: SearchEmbeddingsConfig.optional(),
  altText: AltTextConfig.optional(),
  bluesky: BlueskyConfig.optional(),
  blueskyPds: BlueskyPdsConfig.optional(),
  // Always present, defaults applied; see lib/config/gallery.ts.
  gallery: GalleryLookupConfig,
  // Always present; endpoint is null while route snapping is off.
  fitnessRouting: FitnessRoutingConfig
})
export type Config = z.infer<typeof Config>

let didWarnAboutIgnoredConfigFile = false

const shouldValidateProductionRuntimeSecret = () =>
  process.env.NODE_ENV === 'production' &&
  process.env.NEXT_PHASE !== PHASE_PRODUCTION_BUILD

const validateProductionRuntimeSecret = (config: Config) => {
  if (!shouldValidateProductionRuntimeSecret()) return
  if (config.secretPhase.trim().length >= MINIMUM_PRODUCTION_SECRET_LENGTH) {
    return
  }

  throw new Error(
    'ACTIVITIES_SECRET_PHASE must be at least 32 characters in production runtime'
  )
}

const warnIfIgnoredConfigFileExists = () => {
  if (
    didWarnAboutIgnoredConfigFile ||
    process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD
  ) {
    return
  }

  didWarnAboutIgnoredConfigFile = true
  const configPath = path.join(process.cwd(), IGNORED_CONFIG_FILE_NAME)
  if (!fs.existsSync(configPath)) return

  logger.warn(
    { configPath },
    'Root config.json is no longer supported and will be ignored; migrate settings to ACTIVITIES_* environment variables.'
  )
}

const getLanguagesConfig = () => {
  if (process.env.ACTIVITIES_LANGUAGES === undefined) return undefined

  return getEnvironmentList('ACTIVITIES_LANGUAGES', {
    onInvalidList: 'throw'
  })
}

const getConfigFromEnvironment = () => {
  let config: Config

  try {
    const hostConfig = getHostConfigFromEnvironment({
      onInvalidList: 'throw'
    })

    const altTextConfig = getAltTextConfig()

    config = Config.parse({
      host: hostConfig.host,
      serviceName: process.env.ACTIVITIES_SERVICE_NAME,
      serviceDescription: process.env.ACTIVITIES_SERVICE_DESCRIPTION,
      languages: getLanguagesConfig(),
      secretPhase: getAuthSecretConfig(),
      allowEmails: JSON.parse(process.env.ACTIVITIES_ALLOW_EMAILS || '[]'),
      // Registration is open unless explicitly disabled. Orthogonal to
      // `allowEmails` (which restricts *who* may register when open): setting
      // this to `false` closes new-account sign-up entirely.
      registrationOpen: process.env.ACTIVITIES_REGISTRATION_OPEN !== 'false',
      allowMediaDomains: JSON.parse(
        process.env.ACTIVITIES_ALLOW_MEDIA_DOMAINS || '[]'
      ),
      allowActorDomains: hostConfig.allowActorDomains,
      trustedHosts: hostConfig.trustedHosts,
      trustProxyIpHeaders:
        process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS === 'true',
      federationMode: process.env.ACTIVITIES_FEDERATION_MODE || 'open',
      ...getEmailConfig(),
      ...getAuthConfig(),
      ...getDatabaseConfig(),
      ...getMediaStorageConfig(),
      ...getFitnessStorageConfig(),
      ...getOtelConfig(),
      ...getRequestConfig(),
      ...getQueueConfig(),
      ...getPushConfig(),
      ...getTranslationConfig(),
      ...getSearchEmbeddingsConfig(),
      ...altTextConfig,
      ...getBlueskyConfig(),
      ...getBlueskyPdsConfig(),
      ...getGalleryConfig(altTextConfig?.altText),
      ...getFitnessRoutingConfig()
    })
  } catch (error) {
    if (error instanceof UnsupportedEmailProviderError) throw error

    if (process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD) {
      return null
    }

    const nodeErr = error as NodeJS.ErrnoException
    logger.error('Invalid environment config')
    logger.error(nodeErr)
    return null
  }

  return config
}

export const getConfig = memoize((): Config => {
  warnIfIgnoredConfigFileExists()

  const environmentConfig = getConfigFromEnvironment()
  if (environmentConfig) {
    validateProductionRuntimeSecret(environmentConfig)
    return environmentConfig
  }

  throw new Error('Fail to read Activities.next config')
})

// The scheme auth/base-URL derivation uses. `ACTIVITIES_INSECURE_AUTH=true`
// allows local `http` sign-in; everything else assumes `https`. Kept here so the
// `ACTIVITIES_*` read stays inside `lib/config`.
export const getAuthScheme = (): 'http' | 'https' =>
  process.env.ACTIVITIES_INSECURE_AUTH === 'true' ? 'http' : 'https'

// Build a base URL for an arbitrary host. A host that already carries a scheme
// is returned unchanged; otherwise the configured auth scheme is prefixed. Used
// both for the configured host (`getBaseURL`) and for a per-request trusted host
// when resolving the auth instance for multi-domain passkeys.
export const buildBaseURL = (host: string): string => {
  if (host.includes('://')) return host
  return `${getAuthScheme()}://${host}`
}

export const getBaseURL = (): string => buildBaseURL(getConfig().host)

export type {
  PhotoEditorConfig,
  PhotoEditorModelFile,
  PhotoEditorSubjectModel
} from './photoEditor'

let didWarnAboutPhotoEditorConfig = false

// The photo editor's subject model (see lib/config/photoEditor.ts), read at
// runtime on every call. An invalid model URL turns Select subject off and logs
// one warning per process; it never fails a request or the build.
export const getPhotoEditorConfig = (): PhotoEditorConfig =>
  readPhotoEditorConfig({
    onInvalid: (message) => {
      if (
        didWarnAboutPhotoEditorConfig ||
        process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD
      ) {
        return
      }
      didWarnAboutPhotoEditorConfig = true
      logger.warn({ message })
    }
  })

export type { BlueskyPdsConfig, BlueskyPdsDomainConfig }

export const getPdsConfig = (): BlueskyPdsConfig | null =>
  getConfig().blueskyPds ?? null

// The instance-wide PLC rotation key and directory (see
// lib/config/blueskyPds.ts). Read at runtime on every call, like the other
// optional sections, so a bad value degrades hosted Bluesky accounts instead of
// failing the whole config. The key is a secret and is deliberately kept out of
// the memoized `Config` object so it cannot be logged with the rest of it.
export const getPdsRotationKeyHex = (): string | null => readPdsRotationKeyHex()

export const getPlcDirectoryUrl = (): string => readPlcDirectoryUrl()

export const getPdsDomainForHostname = (
  hostname: string | null | undefined
): BlueskyPdsDomainConfig | null =>
  matchPdsDomainForHostname(hostname, getPdsConfig())

export const isPdsAllowed = (params: {
  email?: string | null
  actorUsernameAtDomain?: string | null
  domain: string
}): boolean => matchPdsAllowed({ ...params, config: getPdsConfig() })

export type { MaintenanceConfig } from './maintenance'

let didWarnAboutMaintenanceConfig = false

// The maintenance sweep's schedule and the queue retention (see
// lib/config/maintenance.ts), read at runtime on every call. An invalid value
// falls back to the default and logs one warning per process.
export const getMaintenanceConfig = (): MaintenanceConfig =>
  readMaintenanceConfig({
    onInvalid: (message) => {
      if (
        didWarnAboutMaintenanceConfig ||
        process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD
      ) {
        return
      }
      didWarnAboutMaintenanceConfig = true
      logger.warn({ message })
    }
  })

export type { WebVitalsConfig } from './webVitals'

let didWarnAboutWebVitalsConfig = false

// Browser Web Vitals sampling and the report endpoint's cap (see
// lib/config/webVitals.ts), read at runtime on every call. An invalid value
// turns reporting off (or restores the default cap) and logs one warning per
// process; it never fails a request or the build.
export const getWebVitalsConfig = (): WebVitalsConfig =>
  readWebVitalsConfig({
    onInvalid: (message) => {
      if (
        didWarnAboutWebVitalsConfig ||
        process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD
      ) {
        return
      }
      didWarnAboutWebVitalsConfig = true
      logger.warn({ message })
    }
  })
