import { isAtprotoDidRefAbsolute } from '@atproto/did'
import { isValidRecordKey, isValidUri } from '@atproto/syntax'
import { z } from 'zod'

import type { PdsSpaceMember } from '@/lib/database/domains/pds/types'
import { PdsError } from '@/lib/services/pds/errors'

// Who may read and write a space, and what of its configuration its readers
// are shown: the reference PDS's rules. This decides who gets private data, so
// anything it does not know (a policy it cannot read, another type) refuses.

export const PERSONALSPACE_POLICY = 'com.atproto.personalspace.policy'
export const MEMBERSPACE_POLICY = 'com.atproto.memberspace.policy'
export const MANAGEDSPACE_POLICY = 'com.atproto.managedspace.policy'

export const POLICY_COLLECTION = 'com.atproto.space.policy'
export const POLICY_RKEY = 'self'
export const MEMBER_COLLECTION = 'com.atproto.memberspace.member'

/**
 * The collections the PDS writes from a space's configuration (a published
 * policy, a memberspace's member list): never written directly.
 */
export const PUBLISHED_COLLECTIONS: readonly string[] = [
  POLICY_COLLECTION,
  MEMBER_COLLECTION
]

// The policy is read on every authorisation, so its app list has an end; the
// reference sets none.
const MAX_ALLOWED_APPS = 100
/** The longest client id a policy may name, or an app prove. */
export const MAX_CLIENT_ID_LENGTH = 2048
// A DID and a service id; the reference sets no end.
const MAX_MANAGING_APP_LENGTH = 1024

const flag = z.boolean().default(false)

// Fields it does not name are dropped, as on the reference.
const PersonalspacePolicy = z.object({ $type: z.literal(PERSONALSPACE_POLICY) })
const MemberspacePolicy = z.object({
  $type: z.literal(MEMBERSPACE_POLICY),
  publicRead: flag,
  publicWrite: flag,
  allowedApps: z
    .array(
      z.string().max(MAX_CLIENT_ID_LENGTH).refine(isValidUri, 'Invalid URI')
    )
    .max(MAX_ALLOWED_APPS)
    .optional(),
  publishPolicy: flag,
  publishMembers: flag
})
const ManagedspacePolicy = z.object({
  $type: z.literal(MANAGEDSPACE_POLICY),
  managingApp: z
    .string()
    .max(MAX_MANAGING_APP_LENGTH)
    .refine(isAtprotoDidRefAbsolute, 'Must be a did#serviceId reference'),
  publishPolicy: flag
})
const SpacePolicy = z.discriminatedUnion('$type', [
  PersonalspacePolicy,
  MemberspacePolicy,
  ManagedspacePolicy
])
const POLICY_TYPES = [
  PERSONALSPACE_POLICY,
  MEMBERSPACE_POLICY,
  MANAGEDSPACE_POLICY
]

type StoredPolicy = z.infer<typeof SpacePolicy>

/**
 * The policy as stored and enforced, as JSON: `personalspace` (the authority
 * alone), `memberspace` (a member list) or `managedspace` (an outside app is
 * asked about each account) with its defaults filled in. Any other type is
 * `400 UnsupportedPolicy`.
 */
export const normalizePdsSpacePolicy = (policy: unknown): string => {
  const type =
    policy && typeof policy === 'object' && !Array.isArray(policy)
      ? (policy as { $type?: unknown }).$type
      : undefined
  if (typeof type !== 'string') {
    throw new PdsError('policy: expected a typed object', 'InvalidRequest')
  }
  if (!POLICY_TYPES.includes(type)) {
    throw new PdsError(`Unsupported policy: ${type}`, 'UnsupportedPolicy')
  }
  const parsed = SpacePolicy.safeParse(policy)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new PdsError(
      `${['policy', ...issue.path].join('/')}: ${issue.message}`,
      'InvalidRequest'
    )
  }
  return JSON.stringify(parsed.data)
}

// A stored policy, or null for one this code would not have stored.
const readPolicy = (policy: string | null): StoredPolicy | null => {
  try {
    const parsed = SpacePolicy.safeParse(JSON.parse(policy ?? 'null'))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

const readMemberspace = (policy: string | null) => {
  const stored = readPolicy(policy)
  return stored?.$type === MEMBERSPACE_POLICY ? stored : null
}

/**
 * The app that says who may read and write the space, a `did#serviceId`
 * reference; null in a space no app manages.
 */
export const readPdsManagingApp = (policy: string | null): string | null => {
  const stored = readPolicy(policy)
  return stored?.$type === MANAGEDSPACE_POLICY ? stored.managingApp : null
}

/** Whether the space has a member list. */
export const isPdsMemberspace = (policy: string | null): boolean =>
  readMemberspace(policy) !== null

/** Whether two stored policies are of one type, and so share their state. */
export const isSamePdsSpacePolicyType = (
  a: string | null,
  b: string | null
): boolean => readPolicy(a)?.$type === readPolicy(b)?.$type

/** Whether the space's readers are shown its policy, as a record. */
export const isPdsSpacePolicyPublished = (policy: string | null): boolean => {
  const stored = readPolicy(policy)
  return stored !== null && 'publishPolicy' in stored && stored.publishPolicy
}

/** Whether the space's readers are shown its member list, as records. */
export const arePdsSpaceMembersPublished = (policy: string | null): boolean =>
  readMemberspace(policy)?.publishMembers === true

/**
 * Whether going from the stored policy `current` to `next` only takes access
 * away: from anyone, from an app, or from all but the authority, with nobody
 * and no app let in and nothing more shown to the space's readers.
 */
export const doesPdsSpacePolicyOnlyClose = (
  current: string | null,
  next: string
): boolean => {
  const from = readPolicy(current)
  const to = readPolicy(next)
  if (!from || !to || from.$type === PERSONALSPACE_POLICY) return false
  // Only the authority is left, and any app of its own: `allowedApps` held it
  // to some.
  if (to.$type === PERSONALSPACE_POLICY) {
    return from.$type === MANAGEDSPACE_POLICY || !from.allowedApps
  }
  // Whom an app lets in is not known here.
  if (from.$type === MANAGEDSPACE_POLICY || to.$type === MANAGEDSPACE_POLICY) {
    return false
  }
  const opens = (['publicRead', 'publicWrite'] as const).map(
    (key) => Number(to[key]) - Number(from[key])
  )
  const isEveryIn = (apps?: string[], others?: string[]) =>
    !others || (apps?.every((app) => others.includes(app)) ?? false)
  const mayGain =
    opens.includes(1) ||
    !isEveryIn(to.allowedApps, from.allowedApps) ||
    (to.publishPolicy && !from.publishPolicy) ||
    (to.publishMembers && !from.publishMembers)
  return (
    !mayGain &&
    (opens.includes(-1) || !isEveryIn(from.allowedApps, to.allowedApps))
  )
}

/** An account as a space's policy sees it. */
export type PdsSpaceCaller = {
  authorityDid: string
  /** Absent on a read that names no account (no delegation token). */
  did: string | undefined
}

/** What a managed space's app said about one account, and which app did. */
export type PdsManagingAppAnswer = {
  managingApp: string
  read: boolean
  write: boolean
}

/**
 * Whether the space's stored `policy` lets an account read or write; `member`
 * is its entry in the member list. The authority always may: only it can change
 * the space, so it cannot lock itself out. A personal space has nobody else. In
 * a memberspace a member may do what its entry says, and anyone may read under
 * `publicRead`; `publicWrite` lets in only those the list does not name, so a
 * member without write access stays out. In a managed space the app the policy
 * names decides: `answer` counts only while it still names the one that gave
 * it, and without one the account is `unanswered`, which lets nobody in.
 */
const mayAccess = (
  access: 'read' | 'write',
  { authorityDid, did }: PdsSpaceCaller,
  policy: string | null,
  member: PdsSpaceMember | null,
  answer: PdsManagingAppAnswer | null
): boolean | 'unanswered' => {
  const stored = readPolicy(policy)
  if (!stored) return false
  if (did === authorityDid) return true
  if (stored.$type === MANAGEDSPACE_POLICY) {
    return answer?.managingApp === stored.managingApp
      ? answer[access]
      : 'unanswered'
  }
  if (stored.$type !== MEMBERSPACE_POLICY) return false
  if (access === 'read') {
    return stored.publicRead || (did !== undefined && !!member?.canRead)
  }
  if (did === undefined) return false
  return member ? member.canWrite : stored.publicWrite
}

/** Whether the space counts the account as a writer: see `mayAccess`. */
export const mayWritePdsSpace =
  (
    caller: PdsSpaceCaller & { did: string },
    answer: PdsManagingAppAnswer | null = null
  ) =>
  (
    policy: string | null,
    member: PdsSpaceMember | null
  ): boolean | 'unanswered' =>
    mayAccess('write', caller, policy, member, answer)

/**
 * What the space's policy answers a sync service that asks to read it for an
 * account, from the app `clientId` (proven, or absent): the account first, so
 * one without access learns nothing, then the app, which a memberspace with
 * `allowedApps` must name. The authority's own apps are held to that list too.
 * `unanswered` is a managed space whose app gave no `answer` for them yet.
 */
export const decidePdsSpaceRead =
  (
    caller: PdsSpaceCaller,
    clientId: string | undefined,
    answer: PdsManagingAppAnswer | null = null
  ) =>
  (
    policy: string | null,
    member: PdsSpaceMember | null
  ): 'allowed' | 'accountRefused' | 'appRefused' | 'unanswered' => {
    const access = mayAccess('read', caller, policy, member, answer)
    if (access !== true) return access || 'accountRefused'
    const allowedApps = readMemberspace(policy)?.allowedApps
    return !allowedApps || allowedApps.some((allowed) => allowed === clientId)
      ? 'allowed'
      : 'appRefused'
  }

/**
 * Whether an account the space lets in has a share of the space's budgets to
 * itself: a member, or anyone a managed space's app let in. Those who are in
 * because everyone is share one.
 */
export const hasOwnPdsSpaceShare = (
  policy: string | null,
  member: PdsSpaceMember | null
): boolean => member !== null || readPdsManagingApp(policy) !== null

/**
 * The record key a member's published record has: the DID, with the encoded
 * port of a localhost `did:web` written plainly, as the reference PDS spells
 * it. Null for a DID that cannot be one.
 */
export const pdsSpaceMemberRecordKey = (did: string): string | null => {
  const rkey = did.replaceAll('%3A', ':')
  return isValidRecordKey(rkey) ? rkey : null
}

/** Refuses a direct write to a collection the PDS publishes policy to. */
export const assertNotPdsSpacePolicyRecord = (collection: string): void => {
  if (PUBLISHED_COLLECTIONS.includes(collection)) {
    throw new PdsError(
      `${collection} records are published by the PDS from a space's configuration and cannot be written directly`,
      'InvalidRequest'
    )
  }
}
