import { PdsError } from '@/lib/services/pds/errors'

import { toSpaceRef } from './ref'

describe('toSpaceRef', () => {
  it('parses a space ref', () => {
    const ref = toSpaceRef(
      'at:space/did:plc:spacereftestspacereftest/com.example.space/self'
    )
    expect(ref.spaceDid).toBe('did:plc:spacereftestspacereftest')
    expect(ref.toString()).toBe(
      'at:space/did:plc:spacereftestspacereftest/com.example.space/self'
    )
  })

  // The reference PDS answers a malformed `space` from its schema check.
  it.each([
    { description: 'no scheme', space: 'not-a-space' },
    { description: 'an AT-URI', space: 'at://did:plc:x/a.b.c/k' },
    { description: 'a bad type', space: 'at:space/did:plc:x/bad type/k' }
  ])('refuses $description as InvalidRequest', ({ space }) => {
    let thrown: unknown
    try {
      toSpaceRef(space)
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(PdsError)
    expect(thrown).toMatchObject({
      code: 'InvalidRequest',
      statusCode: 400,
      message: `Invalid space-ref (got ${JSON.stringify(space)})`
    })
  })
})
