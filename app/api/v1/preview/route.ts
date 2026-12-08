import { z } from 'zod'

import { getConfig } from '@/lib/config'
import { AuthenticatedGuard } from '@/lib/services/guards/AuthenticatedGuard'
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
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const StatusPreviewRequest = z.object({
  type: z.literal('status'),
  text: z.string().max(100_000),
  contentWarning: z.string().max(10_000).optional()
})

const ProfilePreviewRequest = z.object({
  type: z.literal('profile'),
  summary: z.string().max(50_000).optional(),
  fields: z
    .array(
      z.object({
        name: z.string().max(500),
        value: z.string().max(2000)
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
    const customEmojis = await database.getCustomEmojis().catch(() => [])

    if (parsed.data.type === 'status') {
      const { text, contentWarning } = parsed.data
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
