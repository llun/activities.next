import { NextRequest } from 'next/server'

import { getPdsConfig } from '@/lib/config/blueskyPds'
import { getDatabase } from '@/lib/database'
import { getLocalDomainMatcher } from '@/lib/services/domains/localDomains'
import { isServedDomainSnapshotFresh } from '@/lib/services/domains/servedDomainSnapshot'
import { headerHost } from '@/lib/services/guards/headerHost'
import {
  getHostedHandleAnswer,
  getPdsRequestHost,
  isPdsAuthorityName,
  stripHostPort
} from '@/lib/services/pds/host'
import { xrpcOptionsResponse } from '@/lib/services/pds/xrpc'
import { getServedAuthority } from '@/lib/utils/host'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

export const dynamic = 'force-dynamic'

// This text endpoint answers any origin with `*`, like the PDS's XRPC, not
// the reflected origin of `getCORSHeaders`.
const textResponse = (body: string, status: number) =>
  new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*'
    }
  })

const didResponse = (did: string) => textResponse(did, 200)

const notFound = () => textResponse('Not Found', 404)

// GET /.well-known/atproto-did — atproto handle verification over HTTPS.
//
// A host at or below a configured PDS hostname (the PDS hostname itself
// included, unless it is also a served domain: then it is that domain) is only
// ever a hosted account's handle: the DID `getHostedHandleAnswer` gives for
// it, 404 otherwise, never a linked claim.
//
// A served domain is decided by `getHostedHandleAnswer` too: the DID of the
// live hosted repo holding it while that repo's actor may still hold the domain
// and it is effectively active, 404 when that holder is not active. A holder
// that lost eligibility is passed over. While the snapshot is not fresh, so is
// every hosted repo for a request whose own host is not the one served (an
// untrusted Host falls back to the primary host). Then the linked account
// that claimed the domain in Settings › Other networks answers, if any.
export const GET = traceApiRoute('atprotoDid', async (req: NextRequest) => {
  const database = getDatabase()
  if (!database) return notFound()

  const config = getPdsConfig()
  const requestHost = getPdsRequestHost(req.headers)
  if (
    config &&
    requestHost &&
    isPdsAuthorityName(
      stripHostPort(requestHost),
      config,
      await getLocalDomainMatcher(database)
    )
  ) {
    const answer = await getHostedHandleAnswer(
      database,
      stripHostPort(requestHost),
      config
    )
    return answer?.did ? didResponse(answer.did) : notFound()
  }

  // The served host, or the primary one for an untrusted Host (a proxy's
  // internal name): the DID is public, and a verifier always asks with the
  // real name.
  const servedHost = getServedAuthority(headerHost(req.headers)) ?? ''
  const ownHost = getServedAuthority(requestHost)
  if (servedHost && (isServedDomainSnapshotFresh() || servedHost === ownHost)) {
    const answer = await getHostedHandleAnswer(database, servedHost, config)
    if (answer) return answer.did ? didResponse(answer.did) : notFound()
  }

  const account = await database.getBlueskyAccountByInstanceHandle({
    host: servedHost
  })
  return account ? didResponse(account.did) : notFound()
})

export const OPTIONS = traceApiRoute(
  'atprotoDidOptions',
  async (req: NextRequest) =>
    xrpcOptionsResponse(req.headers, 'GET, HEAD, OPTIONS')
)
