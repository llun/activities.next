import { z } from 'zod'

import { Database } from '@/lib/database/types'
import { buildCredentialAccount } from '@/lib/services/accounts/credentialAccount'
import { localizeAccount } from '@/lib/services/accounts/localizeAccount'
import { buildProfile } from '@/lib/services/accounts/profile'
import {
  DISPLAY_NAME_MAX_LENGTH,
  NOTE_MAX_LENGTH,
  PROFILE_FIELD_LIMIT,
  PROFILE_FIELD_NAME_MAX_LENGTH,
  PROFILE_FIELD_VALUE_MAX_LENGTH
} from '@/lib/services/accounts/profileFieldLimits'
import { publishActorUpdate } from '@/lib/services/actors/actorUpdate'
import {
  hasDiscoveryOptOutChange,
  hasFederatedProfileChange
} from '@/lib/services/actors/hasFederatedProfileChange'
import {
  actionLimitResponse,
  checkMediaUploadLimit
} from '@/lib/services/billing/checkActionLimits'
import { checkProfilePicture } from '@/lib/services/contentChecks/checkPicture'
import { ContentCheckUnavailableError } from '@/lib/services/contentChecks/verdict'
import {
  OAuthGuardAnyScope,
  corsErrorResponse
} from '@/lib/services/guards/OAuthGuard'
import { headerHost } from '@/lib/services/guards/headerHost'
import { deleteMediaFile, saveMedia } from '@/lib/services/medias'
import { ACCEPTED_IMAGE_TYPES } from '@/lib/services/medias/constants'
import {
  MediaValidationError,
  StorageFullError
} from '@/lib/services/medias/errors'
import { readValidThumbnail } from '@/lib/services/medias/thumbnailInput'
import {
  MediaSchema,
  MediaStorageSaveFileOutput
} from '@/lib/services/medias/types'
import { exceedsMaxMediaUploadSize } from '@/lib/services/medias/uploadSizeLimit'
import { enqueueHostedBlueskyProfileSync } from '@/lib/services/pds/profileQueue'
import { queueProfileLinkVerification } from '@/lib/services/profile-links/queueProfileLinkVerification'
import { Scope } from '@/lib/types/database/operations'
import { QuoteApprovalPolicy } from '@/lib/types/domain/status'
import { HttpMethod } from '@/lib/utils/http-headers'
import { logger } from '@/lib/utils/logger'
import { ERROR_503, apiResponse } from '@/lib/utils/response'
import { toLoggableError } from '@/lib/utils/toLoggableError'

export const UPDATE_CREDENTIALS_CORS_HEADERS = [
  HttpMethod.enum.OPTIONS,
  HttpMethod.enum.PATCH
]

const FieldAttribute = z.object({
  name: z.string().max(PROFILE_FIELD_NAME_MAX_LENGTH),
  value: z.string().max(PROFILE_FIELD_VALUE_MAX_LENGTH)
})

// Scalar (non-file) update_credentials params. `fields` are normalized from
// Mastodon's `fields_attributes` before parsing.
const UpdateCredentialsRequest = z.object({
  display_name: z.string().max(DISPLAY_NAME_MAX_LENGTH).optional(),
  note: z.string().max(NOTE_MAX_LENGTH).optional(),
  locked: z.union([z.boolean(), z.string()]).optional(),
  bot: z.union([z.boolean(), z.string()]).optional(),
  discoverable: z.union([z.boolean(), z.string()]).optional(),
  indexable: z.union([z.boolean(), z.string()]).optional(),
  hide_collections: z.union([z.boolean(), z.string()]).optional(),
  // Mastodon caps attribution domains at 100 entries; a hostname fits in 255.
  attribution_domains: z.string().max(255).array().max(100).optional(),
  fields: FieldAttribute.array().max(PROFILE_FIELD_LIMIT).optional(),
  // Mastodon 4.6 PATCH /api/v1/profile appearance params. Accepted on both
  // PATCH endpoints so they share one param surface; update_credentials
  // clients simply never send them. Descriptions cap at 1500 chars (Mastodon's
  // media-description limit). Booleans accept the string forms exactly like
  // locked/bot/discoverable because form bodies deliver strings.
  avatar_description: z.string().trim().max(1500).optional(),
  header_description: z.string().trim().max(1500).optional(),
  show_media: z.union([z.boolean(), z.string()]).optional(),
  show_media_replies: z.union([z.boolean(), z.string()]).optional(),
  show_featured: z.union([z.boolean(), z.string()]).optional(),
  source: z
    .object({
      privacy: z.enum(['public', 'unlisted', 'private', 'direct']).optional(),
      sensitive: z.union([z.boolean(), z.string()]).optional(),
      language: z.string().max(20).optional(),
      quote_policy: QuoteApprovalPolicy.optional()
    })
    .optional()
})

const parseBoolean = (
  value: string | boolean | undefined
): boolean | undefined => {
  if (value === undefined) return undefined
  if (typeof value === 'boolean') return value
  const normalized = value.trim().toLowerCase()
  if (['true', '1', 'on', 'yes'].includes(normalized)) return true
  if (['false', '0', 'off', 'no'].includes(normalized)) return false
  return undefined
}

// Sets a nested value from a bracketed form key path, e.g.
// `source[privacy]` or `fields_attributes[0][name]`.
const assignFieldsFromForm = (
  form: FormData
): {
  scalars: Record<string, unknown>
  avatar: File | null
  header: File | null
} => {
  const scalars: Record<string, unknown> = {}
  const source: Record<string, unknown> = {}
  const fieldsByIndex = new Map<string, { name?: string; value?: string }>()
  let avatar: File | null = null
  let header: File | null = null

  for (const [key, raw] of form.entries()) {
    if (key === 'avatar') {
      if (raw instanceof File && raw.size > 0) avatar = raw
      continue
    }
    if (key === 'header') {
      if (raw instanceof File && raw.size > 0) header = raw
      continue
    }
    if (typeof raw !== 'string') continue

    // Rails-style repeated array param (`attribution_domains[]`). The generic
    // scalar fallthrough below is last-write-wins, so arrays are collected
    // explicitly. The bare key is accepted too for lenient clients.
    if (key === 'attribution_domains[]' || key === 'attribution_domains') {
      const domains = Array.isArray(scalars.attribution_domains)
        ? (scalars.attribution_domains as string[])
        : []
      domains.push(raw)
      scalars.attribution_domains = domains
      continue
    }

    const sourceMatch = key.match(/^source\[(\w+)\]$/)
    if (sourceMatch) {
      source[sourceMatch[1]] = raw
      continue
    }

    const fieldMatch = key.match(/^fields_attributes\[(\d+)\]\[(name|value)\]$/)
    if (fieldMatch) {
      const [, index, prop] = fieldMatch
      const entry = fieldsByIndex.get(index) ?? {}
      entry[prop as 'name' | 'value'] = raw
      fieldsByIndex.set(index, entry)
      continue
    }

    scalars[key] = raw
  }

  if (Object.keys(source).length > 0) scalars.source = source
  if (fieldsByIndex.size > 0) {
    scalars.fields = [...fieldsByIndex.entries()]
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([, entry]) => ({
        name: entry.name ?? '',
        value: entry.value ?? ''
      }))
  }

  return { scalars, avatar, header }
}

// Normalizes a JSON body into the same scalar shape (mapping
// `fields_attributes` -> `fields`).
const normalizeJsonBody = (json: Record<string, unknown>) => {
  const { fields_attributes: fieldsAttributes, ...rest } = json
  const scalars: Record<string, unknown> = { ...rest }
  if (Array.isArray(fieldsAttributes)) scalars.fields = fieldsAttributes
  return scalars
}

// Best effort: a failure here leaves an orphan, which is logged rather than
// allowed to mask the error the request is already answering with.
const discardSavedImages = async (
  database: Database,
  accountId: string | undefined,
  savedImages: MediaStorageSaveFileOutput[]
) => {
  if (!accountId) return
  for (const saved of savedImages) {
    try {
      const result = await database.deleteMediaForAccount({
        mediaId: saved.id,
        accountId
      })
      if (result.status !== 'deleted') continue
      await Promise.all(
        result.files.map((filePath) => deleteMediaFile(database, filePath))
      )
    } catch (error) {
      logger.warn({
        message: 'Failed to discard a profile image after a failed update',
        mediaId: saved.id,
        err: toLoggableError(error)
      })
    }
  }
}

// Shared handler for PATCH /api/v1/accounts/update_credentials and
// PATCH /api/v1/profile. Updates the current actor's profile fields (display
// name / note / fields / privacy / avatar / header / appearance flags / ...).
// The response entity differs per route: update_credentials returns the
// CredentialAccount (default `responseEntity: 'credential_account'`), profile
// returns the Mastodon 4.6 Profile entity (`responseEntity: 'profile'`).
// The CORS allow-list also differs (update_credentials = OPTIONS,PATCH;
// profile = OPTIONS,GET,PATCH), so it is passed in.
// Scope: write:accounts (satisfied by the aggregate `write`).
export const updateCredentialsHandler = (
  corsHeaders: HttpMethod[],
  {
    responseEntity = 'credential_account'
  }: { responseEntity?: 'credential_account' | 'profile' } = {}
) =>
  OAuthGuardAnyScope(
    [Scope.enum.write, Scope.enum['write:accounts']],
    async (req, context) => {
      const { currentActor, database } = context

      let scalars: Record<string, unknown> = {}
      let avatarFile: File | null = null
      let headerFile: File | null = null

      const contentType = (req.headers.get('content-type') ?? '').toLowerCase()
      if (contentType.includes('application/json')) {
        const text = await req.text()
        if (text.trim() !== '') {
          let json: unknown
          try {
            json = JSON.parse(text)
          } catch {
            return apiResponse({
              req,
              allowedMethods: corsHeaders,
              data: { error: 'Invalid request body' },
              responseStatusCode: 400
            })
          }
          if (typeof json === 'object' && json !== null) {
            scalars = normalizeJsonBody(json as Record<string, unknown>)
          }
        }
      } else {
        try {
          const form = await req.formData()
          const parsedForm = assignFieldsFromForm(form)
          scalars = parsedForm.scalars
          avatarFile = parsedForm.avatar
          headerFile = parsedForm.header
        } catch {
          scalars = {}
        }
      }

      const parsed = UpdateCredentialsRequest.safeParse(scalars)
      if (!parsed.success) {
        return apiResponse({
          req,
          allowedMethods: corsHeaders,
          data: { error: 'Invalid input' },
          responseStatusCode: 422
        })
      }

      const {
        display_name,
        note,
        locked,
        bot,
        discoverable,
        indexable,
        hide_collections,
        attribution_domains,
        fields: submittedFields,
        source,
        avatar_description,
        header_description,
        show_media,
        show_media_replies,
        show_featured
      } = parsed.data
      // Like Mastodon's `fields_attributes`, a row with a blank name and a
      // blank value is dropped; a name with an empty value is kept.
      const fields = submittedFields?.filter(
        (field) => field.name.trim() !== '' || field.value.trim() !== ''
      )

      // Persist avatar/header through the shared media-save pipeline and store
      // the resulting URLs as actor settings. An invalid file (wrong type/too
      // large) is a 422; a valid file with no storage configured leaves the
      // existing image unchanged (saveMedia returns null).
      //
      // Both files are validated before either is saved: validating and saving
      // in one pass would persist the avatar and then 422 on an invalid header,
      // leaving the avatar orphaned in storage (and against the quota) even
      // though the request failed and the actor was never updated.
      let iconUrl: string | undefined
      let headerImageUrl: string | undefined
      const imageUploads = (
        [
          [avatarFile, (url: string) => (iconUrl = url)],
          [headerFile, (url: string) => (headerImageUrl = url)]
        ] as const
      ).flatMap(([file, assign]) =>
        file ? [{ file, assign, media: MediaSchema.safeParse({ file }) }] : []
      )

      // The size cap is the resolved `media.maxFileSize` server setting (a
      // database read), so it is checked here rather than inside MediaSchema.
      // MediaSchema also admits video and audio, which an avatar or header is
      // not, so the declared type is narrowed to images here.
      const hasInvalidImage =
        imageUploads.some(
          ({ file, media }) =>
            !media.success || !ACCEPTED_IMAGE_TYPES.includes(file.type)
        ) ||
        (await exceedsMaxMediaUploadSize(
          imageUploads.map(({ file }) => file),
          database,
          currentActor.account?.id
        ))
      const invalidImageResponse = (error = 'Invalid image file') =>
        apiResponse({
          req,
          allowedMethods: corsHeaders,
          data: { error },
          responseStatusCode: 422
        })
      if (hasInvalidImage) return invalidImageResponse()
      const planLimit = await checkMediaUploadLimit(
        database,
        currentActor,
        imageUploads.length
      )
      if (planLimit) return actionLimitResponse(req, corsHeaders, planLimit)

      const savedImages: MediaStorageSaveFileOutput[] = []
      try {
        // Decode BOTH before saving either: the declared type is only a claim,
        // and bytes the image pipeline cannot read used to surface from
        // `saveMedia` as an unhandled 500 — after the avatar was already
        // stored, if it was the header that failed.
        for (const { file } of imageUploads) {
          const buffer = await readValidThumbnail(file)
          const refusal = await checkProfilePicture(database, currentActor, {
            read: async () => ({ buffer, mimeType: file.type })
          })
          if (refusal) {
            return apiResponse({
              req,
              allowedMethods: corsHeaders,
              data: { error: refusal.error },
              responseStatusCode: refusal.status
            })
          }
        }
        for (const { assign, media } of imageUploads) {
          if (!media.success) continue
          const saved = await saveMedia(database, currentActor, media.data)
          if (saved) {
            savedImages.push(saved)
            assign(saved.url)
          }
        }
      } catch (error) {
        // Nothing references an image saved before the failure, so it would
        // only sit in storage and count against the quota.
        await discardSavedImages(
          database,
          currentActor.account?.id,
          savedImages
        )
        if (error instanceof StorageFullError) {
          return invalidImageResponse(error.message)
        }
        if (error instanceof MediaValidationError) {
          return invalidImageResponse()
        }
        if (error instanceof ContentCheckUnavailableError) {
          return apiResponse({
            req,
            allowedMethods: corsHeaders,
            data: ERROR_503,
            responseStatusCode: 503
          })
        }
        logger.error({
          message: 'Failed to save profile image',
          actorId: currentActor.id,
          err: toLoggableError(error)
        })
        return apiResponse({
          req,
          allowedMethods: corsHeaders,
          data: { error: 'Internal Server Error' },
          responseStatusCode: 500
        })
      }

      const manuallyApprovesFollowers = parseBoolean(locked)
      const botFlag = parseBoolean(bot)
      const discoverableFlag = parseBoolean(discoverable)
      const indexableFlag = parseBoolean(indexable)
      const hideCollectionsFlag = parseBoolean(hide_collections)
      const showMediaFlag = parseBoolean(show_media)
      const showMediaRepliesFlag = parseBoolean(show_media_replies)
      const showFeaturedFlag = parseBoolean(show_featured)
      const sensitiveFlag = parseBoolean(source?.sensitive)
      // Normalize attribution domains: trim, lowercase, drop empties, dedupe.
      // An explicit empty array clears the stored list.
      const attributionDomains =
        attribution_domains !== undefined
          ? [
              ...new Set(
                attribution_domains
                  .map((domain) => domain.trim().toLowerCase())
                  .filter((domain) => domain.length > 0)
              )
            ]
          : undefined

      // Changes are measured against the stored actor as read under the
      // save's own row lock (`before`), not a read made earlier: a concurrent
      // save may have committed in between.
      const { before, after: updatedActor } =
        await database.updateActorWithPrevious({
          actorId: currentActor.id,
          ...(display_name !== undefined ? { name: display_name } : null),
          ...(note !== undefined ? { summary: note } : null),
          ...(manuallyApprovesFollowers !== undefined
            ? { manuallyApprovesFollowers }
            : null),
          ...(botFlag !== undefined ? { bot: botFlag } : null),
          ...(discoverableFlag !== undefined
            ? { discoverable: discoverableFlag }
            : null),
          ...(indexableFlag !== undefined
            ? { indexable: indexableFlag }
            : null),
          ...(hideCollectionsFlag !== undefined
            ? { hideCollections: hideCollectionsFlag }
            : null),
          ...(attributionDomains !== undefined ? { attributionDomains } : null),
          ...(fields !== undefined ? { fields } : null),
          ...(source?.privacy !== undefined
            ? { defaultPrivacy: source.privacy }
            : null),
          ...(sensitiveFlag !== undefined
            ? { defaultSensitive: sensitiveFlag }
            : null),
          ...(source?.language !== undefined
            ? { defaultLanguage: source.language }
            : null),
          ...(source?.quote_policy !== undefined
            ? { defaultQuotePolicy: source.quote_policy }
            : null),
          ...(iconUrl !== undefined ? { iconUrl } : null),
          ...(headerImageUrl !== undefined ? { headerImageUrl } : null),
          ...(avatar_description !== undefined
            ? { avatarDescription: avatar_description }
            : null),
          ...(header_description !== undefined
            ? { headerDescription: header_description }
            : null),
          ...(showMediaFlag !== undefined
            ? { showMedia: showMediaFlag }
            : null),
          ...(showMediaRepliesFlag !== undefined
            ? { showMediaReplies: showMediaRepliesFlag }
            : null),
          ...(showFeaturedFlag !== undefined
            ? { showFeatured: showFeaturedFlag }
            : null)
        })
      // Only a change to what the federated Person carries is sent: this also
      // saves posting defaults, tab flags and alt texts, which remote servers
      // never see. `before` and `after` are read in one transaction under the
      // row lock, so a null `before` next to a saved actor cannot happen;
      // publishing then is only a defensive default.
      if (
        updatedActor &&
        (!before || hasFederatedProfileChange(before, updatedActor))
      ) {
        await publishActorUpdate({ actorId: currentActor.id })
      } else if (
        updatedActor &&
        before &&
        hasDiscoveryOptOutChange(before, updatedActor)
      ) {
        // The Person is unchanged (an unset flag already federates as false),
        // but a Bluesky account hosted here still gets its opt-out record.
        await enqueueHostedBlueskyProfileSync({ actorId: currentActor.id })
      }
      if (updatedActor && fields !== undefined) {
        await queueProfileLinkVerification({
          actorId: currentActor.id,
          before: before?.fields,
          after: fields,
          remote: false
        })
      }

      const [account, followRequestsCount] = await Promise.all([
        database.getMastodonActorFromId({
          id: currentActor.id,
          signedIn: true
        }),
        database.getFollowRequestsCount({ targetActorId: currentActor.id })
      ])
      if (!account) {
        logger.error({ message: 'updateCredentialsHandler: actor not found' })
        return apiResponse({
          req,
          allowedMethods: corsHeaders,
          data: { error: 'Account not found' },
          responseStatusCode: 500
        })
      }
      if (responseEntity === 'profile') {
        const settings = await database.getActorSettings({
          actorId: currentActor.id
        })
        return apiResponse({
          req,
          allowedMethods: corsHeaders,
          data: buildProfile({ account, settings })
        })
      }
      // Render the acct relative to the domain the client connected through,
      // matching getCredentialAccountHandler (verify_credentials).
      return apiResponse({
        req,
        allowedMethods: corsHeaders,
        data: buildCredentialAccount({
          account: localizeAccount(account, headerHost(req.headers)),
          followRequestsCount
        })
      })
    },
    { errorResponse: corsErrorResponse(corsHeaders) }
  )
