import { PHASE_PRODUCTION_BUILD } from 'next/dist/shared/lib/constants'
import { z } from 'zod'

import { logger } from '@/lib/utils/logger'

export const FitnessRoutingConfig = z.object({
  endpoint: z.string().nullable(),
  apiKey: z.string().nullable()
})
export type FitnessRoutingConfig = z.infer<typeof FitnessRoutingConfig>

const ENDPOINT_NAME = 'ACTIVITIES_FITNESS_ROUTING_ENDPOINT'

// Unset, blank or invalid means route snapping is off. An invalid value logs
// one warning and never throws, so a typo cannot take the server (or
// `next build`) down for an optional integration.
const readEndpoint = (): string | null => {
  const raw = process.env[ENDPOINT_NAME]?.trim()
  if (!raw) return null

  try {
    const url = new URL(raw)
    // The raw text is searched because a bare `?` or `#` leaves `url.search`
    // and `url.hash` empty.
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !/[?#]/.test(raw)
    ) {
      return `${url.origin}${url.pathname}`.replace(/\/+$/, '')
    }
  } catch {
    // Falls through to the warning below.
  }

  if (process.env.NEXT_PHASE !== PHASE_PRODUCTION_BUILD) {
    logger.warn({
      message: `${ENDPOINT_NAME} must be an https URL without credentials, a query string or a fragment; route snapping is off`
    })
  }
  return null
}

export const getFitnessRoutingConfig = (): {
  fitnessRouting: FitnessRoutingConfig
} => {
  const endpoint = readEndpoint()
  const apiKey = process.env.ACTIVITIES_FITNESS_ROUTING_API_KEY?.trim()
  return {
    fitnessRouting: { endpoint, apiKey: endpoint && apiKey ? apiKey : null }
  }
}
