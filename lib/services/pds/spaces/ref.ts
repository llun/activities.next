import { SpaceRef } from '@atproto/syntax'

import { MAX_PDS_SPACE_DID_LENGTH } from '@/lib/services/pds/constants'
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

/** Refuses a space whose authority's DID is longer than its column. */
export const assertPdsSpaceAuthorityLength = (ref: SpaceRef): void => {
  if (ref.spaceDid.length > MAX_PDS_SPACE_DID_LENGTH) {
    throw new PdsError('Space authority DID is too long', 'InvalidRequest')
  }
}

export class PdsSpaceNotFoundError extends PdsError {
  constructor() {
    super('Space not found', 'SpaceNotFound', 400)
  }
}
