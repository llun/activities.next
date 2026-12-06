import { XRPC_CORS_EXPOSE_HEADERS } from './xrpc'

describe('XRPC CORS', () => {
  it('exposes the DPoP headers to browser clients', () => {
    const exposed = XRPC_CORS_EXPOSE_HEADERS.split(',').map((h) => h.trim())
    expect(exposed).toContain('dpop-nonce')
    expect(exposed).toContain('www-authenticate')
  })
})
