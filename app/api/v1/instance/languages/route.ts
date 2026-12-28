import { HttpMethod } from '@/lib/utils/http-headers'
import { getLanguageOptions } from '@/lib/utils/language/languageOptions'
import { apiResponse, defaultOptions } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.GET]

export const OPTIONS = defaultOptions(CORS_HEADERS)

// Every language a post can be marked with, as Mastodon lists them for an
// app's language picker.
export const GET = traceApiRoute('getInstanceLanguages', async (req) =>
  apiResponse({
    req,
    allowedMethods: CORS_HEADERS,
    data: getLanguageOptions().map(({ value, label }) => ({
      code: value,
      name: label
    }))
  })
)
