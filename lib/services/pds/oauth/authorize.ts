import type { Database } from '@/lib/database/types'

import { PdsOAuthError } from './errors'
import { parsePdsOAuthRequestUri } from './par'

/**
 * Resolves the authorize request to the consent page on the served domain:
 * `client_id` and `request_uri` must name a live stored request of that client
 * on this PDS domain. Answers the URL to redirect to (the page arrives in a
 * later PR). A bad request is a plain 400: without a stored request there is
 * no validated redirect URI to send an error back to.
 */
export const handlePdsOAuthAuthorize = async ({
  database,
  domain,
  servedDomain,
  clientId,
  requestUri,
  now = Date.now()
}: {
  database: Database
  domain: string
  servedDomain: string
  clientId: string | null
  requestUri: string | null
  now?: number
}): Promise<string> => {
  if (!clientId || !requestUri) {
    throw new PdsOAuthError(
      'invalid_request',
      'client_id and request_uri are required'
    )
  }
  const id = parsePdsOAuthRequestUri(requestUri)
  if (!id) throw new PdsOAuthError('invalid_request', 'Invalid request_uri')

  const request = await database.getPdsOAuthRequest({ id })
  if (
    !request ||
    request.domain !== domain ||
    request.clientId !== clientId ||
    request.expiresAt <= now
  ) {
    throw new PdsOAuthError('invalid_request', 'Unknown or expired request_uri')
  }

  const query = new URLSearchParams({
    request_uri: requestUri,
    client_id: clientId
  })
  return `https://${servedDomain}/oauth/bluesky?${query.toString()}`
}
