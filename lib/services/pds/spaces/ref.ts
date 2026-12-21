import { SpaceRef } from '@atproto/syntax'

import { PdsError } from '@/lib/services/pds/errors'

/** A space ref string as a `SpaceRef`, or `400 InvalidSpaceUri`. */
export const toSpaceRef = (space: string): SpaceRef => {
  try {
    return SpaceRef.parse(space)
  } catch (cause) {
    throw new PdsError(`Not a space uri: ${space}`, 'InvalidSpaceUri', 400, {
      cause
    })
  }
}

export class PdsSpaceNotFoundError extends PdsError {
  constructor() {
    super('Space not found', 'SpaceNotFound', 400)
  }
}
