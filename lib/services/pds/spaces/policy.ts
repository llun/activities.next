import { PdsError } from '@/lib/services/pds/errors'

export const PERSONALSPACE_POLICY = 'com.atproto.personalspace.policy'

// The collections the reference PDS writes from a space's configuration
// (a published policy, a memberspace's member list): never written directly.
const PUBLISHED_COLLECTIONS = new Set([
  'com.atproto.space.policy',
  'com.atproto.memberspace.member'
])

/**
 * The policy as stored and enforced: only `com.atproto.personalspace.policy`
 * (the authority alone; unknown fields dropped), as JSON. Every other policy,
 * memberspace and managedspace included, is `400 UnsupportedPolicy`.
 */
export const normalizePdsSpacePolicy = (policy: unknown): string => {
  const type =
    policy && typeof policy === 'object' && !Array.isArray(policy)
      ? (policy as { $type?: unknown }).$type
      : undefined
  if (typeof type !== 'string') {
    throw new PdsError('policy: expected a typed object', 'InvalidRequest')
  }
  if (type !== PERSONALSPACE_POLICY) {
    throw new PdsError(`Unsupported policy: ${type}`, 'UnsupportedPolicy')
  }
  return JSON.stringify({ $type: PERSONALSPACE_POLICY })
}

const policyType = (policy: string | null): unknown => {
  try {
    return (JSON.parse(policy ?? 'null') as { $type?: unknown } | null)?.$type
  } catch {
    return undefined
  }
}

/**
 * Whether a space's stored policy counts `writerDid` as a writer: a personal
 * space has its authority alone, and any other policy nobody.
 */
export const mayWritePdsSpace =
  ({ authorityDid, writerDid }: { authorityDid: string; writerDid: string }) =>
  (policy: string | null): boolean =>
    policyType(policy) === PERSONALSPACE_POLICY && writerDid === authorityDid

/**
 * Whether any policy a space here can have could count `writerDid` as a writer,
 * asked before anything is looked up for that DID. Spaces here are personal
 * only, so none but the authority can be: a policy that lets others write has
 * to widen this too.
 */
export const mayBePdsSpaceWriter = ({
  authorityDid,
  writerDid
}: {
  authorityDid: string
  writerDid: string
}): boolean => writerDid === authorityDid

/** Refuses a direct write to a collection the PDS publishes policy to. */
export const assertNotPdsSpacePolicyRecord = (collection: string): void => {
  if (PUBLISHED_COLLECTIONS.has(collection)) {
    throw new PdsError(
      `${collection} records are published by the PDS from a space's configuration and cannot be written directly`,
      'InvalidRequest'
    )
  }
}
