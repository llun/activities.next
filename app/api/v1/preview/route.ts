import { z } from 'zod'

import { getConfig } from '@/lib/config'
import type { Database } from '@/lib/database/types'
import { AuthenticatedGuard } from '@/lib/services/guards/AuthenticatedGuard'
import { getResolvedServerSettings } from '@/lib/services/serverSettings'
import type { CustomEmojiData } from '@/lib/types/domain/customEmoji'
import { logger } from '@/lib/utils/logger'
import {
  HTTP_STATUS,
  apiErrorResponse,
  apiResponse
} from '@/lib/utils/response'
import { formatProfileFieldValue } from '@/lib/utils/text/formatProfileFieldValue'
import { getEmojiTags } from '@/lib/utils/text/getEmojiTags'
import {
  processStatusTextContent,
  sanitizeHtmlWithEmojis
} from '@/lib/utils/text/processStatusText'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const HARD_TEXT_MAX_LENGTH = 50_000
const EMOJI_CACHE_TTL_MS = 60_000

const emojiCacheByDb = new WeakMap<
  Database,
  { expiresAt: number; emojis: CustomEmojiData[] }
>()

const getCachedCustomEmojis = async (
  database: Database
): Promise<CustomEmojiData[]> => {
  const now = Date.now()
  const cached = emojiCacheByDb.get(database)
  if (cached && cached.expiresAt > now) {
    return cached.emojis
  }
  try {
    const emojis = await database.getCustomEmojis()
    emojiCacheByDb.set(database, {
      expiresAt: now + EMOJI_CACHE_TTL_MS,
      emojis
    })
    return emojis
  } catch (error) {
    // Render without custom emoji this time, and do not cache the failure.
    logger.warn({
      message: 'Failed to load custom emojis for preview',
      err: toLoggableError(error)
    })
    return []
  }
}

const StatusPreviewRequest = z.object({
  type: z.literal('status'),
  text: z.string().max(HARD_TEXT_MAX_LENGTH),
  contentWarning: z.string().max(2_000).optional()
})

const ProfilePreviewRequest = z.object({
  type: z.literal('profile'),
  summary: z.string().max(10_000).optional(),
  fields: z
    .array(
      z.object({
        name: z.string().max(500),
        value: z.string().max(2_000)
      })
    )
    .max(20)
    .optional()
})

const PreviewRequest = z.discriminatedUnion('type', [
  StatusPreviewRequest,
  ProfilePreviewRequest
])

export const POST = traceApiRoute(
  'previewHtml',
  AuthenticatedGuard(async (req, context) => {
    const body = await req.json().catch(() => null)
    const parsed = PreviewRequest.safeParse(body)
    if (!parsed.success) {
      return apiErrorResponse(HTTP_STATUS.BAD_REQUEST)
    }

    const { database } = context

    if (parsed.data.type === 'status') {
      const { text, contentWarning } = parsed.data
      const { posts } = await getResolvedServerSettings(database)
      // Allow a small margin above posts.maxCharacters so typing slightly over
      // the counter still previews without allowing unbounded payloads.
      const previewCharCap = Math.min(
        HARD_TEXT_MAX_LENGTH,
        Math.max(posts.maxCharacters * 2, posts.maxCharacters + 500)
      )
      if (text.length > previewCharCap) {
        return apiResponse({
          req,
          allowedMethods: ['POST'],
          data: { error: 'Preview text exceeds maximum length' },
          responseStatusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY
        })
      }

      const customEmojis = await getCachedCustomEmojis(database)
      const combinedText = contentWarning ? `${text} ${contentWarning}` : text
      const emojiTags = getEmojiTags(combinedText, customEmojis).map((tag) => ({
        id: '',
        statusId: '',
        type: 'emoji' as const,
        name: tag.name,
        value: tag.value,
        createdAt: 0,
        updatedAt: 0
      }))
      const html = processStatusTextContent(
        getConfig().host,
        text,
        emojiTags,
        true
      )
      return apiResponse({
        req,
        allowedMethods: ['POST'],
        data: { html }
      })
    }

    const customEmojis = await getCachedCustomEmojis(database)
    const { summary = '', fields = [] } = parsed.data
    const combinedProfileText = [
      summary,
      ...fields.map((field) => `${field.name} ${field.value}`)
    ].join(' ')
    const emojiTags = getEmojiTags(combinedProfileText, customEmojis).map(
      (tag) => ({
        type: 'emoji' as const,
        name: tag.name,
        value: tag.value
      })
    )

    const summaryHtml = summary
      ? sanitizeHtmlWithEmojis(summary, emojiTags)
      : ''
    const sanitizedFields = fields.map((field) => ({
      name: field.name.trim(),
      value: sanitizeHtmlWithEmojis(
        formatProfileFieldValue(field.value),
        emojiTags
      )
    }))

    return apiResponse({
      req,
      allowedMethods: ['POST'],
      data: {
        summaryHtml,
        fields: sanitizedFields
      }
    })
  })
)
