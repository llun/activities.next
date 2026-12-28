import { NextRequest } from 'next/server'

import type { PdsXrpcHandler } from '@/lib/services/pds/dispatch'

import { handleGetSpaceDelegationToken, handleListSpaces } from './xrpc'

// The wrapper lets only OAuth sessions through; here it lets an app password's
// through, to show that a method about spaces of any authority refuses it by
// itself.
vi.mock('./auth', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  withSpaceSession: (
    _context: unknown,
    _access: unknown,
    run: (database: unknown, session: unknown) => Promise<Response>
  ) =>
    run(
      { consumeRateLimit: async () => ({ allowed: true }) },
      { kind: 'app-password', did: 'did:plc:owner' }
    )
}))

describe('a session that is not OAuth', () => {
  it.each<[string, PdsXrpcHandler, string]>([
    [
      'getDelegationToken',
      handleGetSpaceDelegationToken,
      '?space=at:space/did:plc:other/com.example.space/self'
    ],
    ['listSpaces', handleListSpaces, '']
  ])('is refused by %s itself', async (name, handler, query) => {
    const nsid = `com.atproto.space.${name}`
    await expect(
      handler({
        req: new NextRequest(`https://pds.example/xrpc/${nsid}${query}`),
        pdsDomain: {} as never,
        nsid,
        isHead: false
      })
    ).rejects.toThrow('Bad token scope')
  })
})
