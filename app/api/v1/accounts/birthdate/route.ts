import { z } from 'zod'

import { AuthenticatedGuard } from '@/lib/services/guards/AuthenticatedGuard'
import { isValidBirthDate } from '@/lib/utils/birthDate'
import { HttpMethod } from '@/lib/utils/http-headers'
import { ERROR_400, apiResponse, defaultOptions } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

// `''` (or null) clears the stored date; anything else must be a real
// `YYYY-MM-DD` calendar date, not in the future and not before 1900-01-01.
const UpdateBirthDateRequest = z.object({
  birthDate: z.string().trim().nullable()
})

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.POST]

export const OPTIONS = defaultOptions(CORS_HEADERS)

export const POST = traceApiRoute(
  'updateAccountBirthDate',
  AuthenticatedGuard(async (req, context) => {
    const { database } = context
    const account = context.currentActor.account!

    let json: unknown
    try {
      json = await req.json()
    } catch {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_400,
        responseStatusCode: 400
      })
    }

    const parsed = UpdateBirthDateRequest.safeParse(json)
    if (!parsed.success) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: { error: 'Invalid birthdate' },
        responseStatusCode: 422
      })
    }

    const birthDate = parsed.data.birthDate
    if (birthDate !== null && birthDate !== '') {
      if (!isValidBirthDate(birthDate, new Date())) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: {
            error: 'Enter a real date between 1900 and today'
          },
          responseStatusCode: 422
        })
      }
    }

    await database.updateAccountBirthDate({
      accountId: account.id,
      birthDate: birthDate || null
    })

    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: { success: true }
    })
  })
)
