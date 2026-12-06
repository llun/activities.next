import type { Database } from '@/lib/database/types'

import { getOAuthAccessTokenSession } from './accessToken'
import { authenticatePdsOAuthClient } from './clientAuth'
import { resolvePdsOAuthClient } from './clientMetadata'
import { PdsOAuthError } from './errors'
import { hashOAuthToken, splitOAuthToken } from './token'

/**
 * The revocation endpoint (RFC 7009): authenticates the client, then ends the
 * session an access or refresh token names. An unknown or already-revoked
 * token is still a 200, as the RFC requires.
 */
export const handlePdsOAuthRevoke = async ({
  database,
  domain,
  issuer,
  params,
  now = Date.now()
}: {
  database: Database
  domain: string
  issuer: string
  params: URLSearchParams
  now?: number
}): Promise<void> => {
  const clientId = params.get('client_id')
  if (!clientId) {
    throw new PdsOAuthError('invalid_request', 'client_id is required')
  }
  const client = await resolvePdsOAuthClient(clientId)
  await authenticatePdsOAuthClient({ database, client, issuer, params, now })

  const token = params.get('token')
  if (!token) return

  const access = getOAuthAccessTokenSession(token, { domain })
  if (access && access.clientId === client.clientId) {
    const session = await database.getPdsOAuthSession({ id: access.sessionId })
    if (session && session.domain === domain) {
      await database.deletePdsOAuthSession({ id: session.id })
    }
    return
  }

  const parsed = splitOAuthToken(token)
  if (!parsed) return
  const session = await database.getPdsOAuthSessionByRefreshTokenHash({
    refreshTokenHash: hashOAuthToken(token)
  })
  if (
    session &&
    session.domain === domain &&
    session.clientId === client.clientId
  ) {
    await database.deletePdsOAuthSession({ id: session.id })
  }
}
