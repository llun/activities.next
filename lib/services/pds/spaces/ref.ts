import { SpaceRef } from '@atproto/syntax'

import { PdsError } from '@/lib/services/pds/errors'

/**
 * A space ref string as a `SpaceRef`, or `400 InvalidRequest`: the reference
 * PDS types `space` as a `space-ref`, so its schema validation refuses a
 * malformed one as `InvalidRequest` before its own `InvalidSpaceUri` check
 * can run, and that is the name a client sees.
 */
export const toSpaceRef = (space: string): SpaceRef => {
  try {
    return SpaceRef.parse(space)
  } catch (cause) {
    throw new PdsError(
      `Invalid space-ref (got ${JSON.stringify(space)})`,
      'InvalidRequest',
      400,
      { cause }
    )
  }
}

export class PdsSpaceNotFoundError extends PdsError {
  constructor() {
    super('Space not found', 'SpaceNotFound', 400)
  }
}
