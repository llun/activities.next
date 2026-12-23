// Parameter and result types of the served-domain domain: the `domains` table
// behind Admin › Served domains. lib/types/database/operations.ts re-exports them.
import type { BillingPlan } from '@/lib/services/billing/plans'
import type { DomainFeature } from '@/lib/services/domains/domainFeatures'
import type { BlueskyHostingPolicy } from '@/lib/services/pds/hostingPolicyTypes'

export type ServedDomainStatus = 'on' | 'off'

export type DomainCheckItemStatus = 'passed' | 'failed' | 'skipped'

// One line of a reachability check, as the admin page shows it.
export type DomainCheckItem = {
  key: 'dns' | 'tls' | 'host'
  status: DomainCheckItemStatus
}

export type DomainCheckResult = {
  passed: boolean
  // Why the check stopped, for the copy under the failed items.
  reason:
    | 'passed'
    | 'dns'
    | 'private-address'
    | 'tls'
    | 'unreachable'
    | 'host-header'
    | 'other-server'
  items: DomainCheckItem[]
}

// A row of `domains`. `createdAt`/`updatedAt`/`lastCheckedAt` are epoch
// milliseconds whatever the backend stores.
export type ServedDomainData = {
  id: string
  // Normalized authority (`normalizeServedDomainChoice`).
  domain: string
  status: ServedDomainStatus
  // The domain's own identity; null means "Same as server" (Admin › Server settings).
  name: string | null
  description: string | null
  contactEmail: string | null
  // The local profile shown as this domain's contact; null means none is set
  // (a domain that sells a plan then shows none, any other the server's admin).
  contactActorId: string | null
  // The bare address this domain's email is sent from; null means the server's.
  emailFromAddress: string | null
  // The optional features this domain turns off; empty means none.
  disabledFeatures: DomainFeature[]
  signupsOpen: boolean
  // Same matching as `registrations.allowEmails`; empty allows any address.
  // Null when the stored value cannot be read as a list: not the same as
  // empty, so no caller may treat it as "anyone" (`signupsOpen` is then false).
  allowedEmails: string[] | null
  allowExistingUsers: boolean
  // The plan a new account on this domain has to pay for; null means sign-ups
  // here are free.
  signupPlan: BillingPlan | null
  // How many accounts may sign up here in 24 hours while the domain sells a
  // plan; null means the default (lib/services/domains/signUpLimit.ts).
  signupDailyLimit: number | null
  // Who may host a Bluesky account on this domain; null means the domain has
  // no setting of its own and ACTIVITIES_BLUESKY_PDS's allowlists decide.
  blueskyHostingPolicy: BlueskyHostingPolicy | null
  // The 'listed' policy's lists, null when not set. An unreadable stored value
  // reads as an empty list, which allows nobody.
  blueskyHostingAllowEmails: string[] | null
  blueskyHostingAllowActors: string[] | null
  // The actor id that alone may hold this domain's bare handle as its
  // Bluesky handle (an admin's profile on any served domain); null means an
  // admin's profile on this domain.
  blueskyBareHandleActorId: string | null
  // "Sign in from Bluesky apps"; null means the domain has no setting of its
  // own and ACTIVITIES_BLUESKY_PDS's `clientSignIn` decides.
  blueskyClientSignIn: boolean | null
  lastCheckedAt: number | null
  lastCheckStatus: 'passed' | 'failed' | null
  lastCheckResult: DomainCheckResult | null
  createdAt: number
  updatedAt: number
}

// A domain's own terms of service and privacy policy (Markdown), null when it
// uses the server's. `*UpdatedAt` is when that text last changed (epoch ms),
// null while there is none. Kept out of `ServedDomainData` because the lists
// (and the served-domain snapshot, reloaded every 30 s) never need them.
export type ServedDomainPolicies = {
  termsOfService: string | null
  termsOfServiceUpdatedAt: number | null
  privacyPolicy: string | null
  privacyPolicyUpdatedAt: number | null
}

export type ServedDomainWithPoliciesData = ServedDomainData &
  ServedDomainPolicies

// Identity and policy columns a create or update may set. Undefined leaves a
// column as it is (on create: null); null clears it. The caller decides the
// `*UpdatedAt` values (lib/services/domains/adminDomains.ts).
type ServedDomainIdentityParams = {
  name?: string | null
  description?: string | null
  contactEmail?: string | null
  contactActorId?: string | null
  emailFromAddress?: string | null
  // Empty or null clears the list.
  disabledFeatures?: DomainFeature[] | null
  termsOfService?: string | null
  termsOfServiceUpdatedAt?: number | null
  privacyPolicy?: string | null
  privacyPolicyUpdatedAt?: number | null
}

// The Bluesky hosting columns a create or update may set. Undefined leaves a
// column as it is (on create: null); null clears it.
type ServedDomainHostingParams = {
  blueskyHostingPolicy?: BlueskyHostingPolicy | null
  blueskyHostingAllowEmails?: string[] | null
  blueskyHostingAllowActors?: string[] | null
  blueskyBareHandleActorId?: string | null
  blueskyClientSignIn?: boolean | null
  // Also deletes the Bluesky app sessions of every hosted repo on the domain
  // (app passwords stay), in the same transaction: set when a save turns app
  // sign-in off.
  endPdsSessions?: boolean
}

export type CreateServedDomainParams = ServedDomainIdentityParams &
  ServedDomainHostingParams & {
    domain: string
    status?: ServedDomainStatus
    signupsOpen?: boolean
    allowedEmails?: string[]
    allowExistingUsers?: boolean
    signupPlan?: BillingPlan | null
    signupDailyLimit?: number | null
    check?: DomainCheckResult | null
  }

export type UpdateServedDomainParams = ServedDomainIdentityParams &
  ServedDomainHostingParams & {
    domain: string
    status?: ServedDomainStatus
    signupsOpen?: boolean
    allowedEmails?: string[]
    allowExistingUsers?: boolean
    signupPlan?: BillingPlan | null
    signupDailyLimit?: number | null
    check?: DomainCheckResult
  }

export type GetServedDomainParams = { domain: string }
export type DeleteServedDomainParams = { domain: string }
export type CountLocalActorsByDomainParams = { domains: string[] }

// A local actor that blocks turning a domain off or removing it: either its
// current handle is on the domain, or its immutable actor id still names it
// (a rename never changes the id).
export type LocalActorOnDomain = {
  id: string
  username: string
  domain: string
}

export type GetLocalActorsOnDomainParams = { domain: string }

export interface ServedDomainDatabase {
  // Inserts a row (status `off` unless given). Throws on a duplicate domain.
  createServedDomain(
    params: CreateServedDomainParams
  ): Promise<ServedDomainData>
  // Partial update; bumps updatedAt. Null when the domain has no row.
  updateServedDomain(
    params: UpdateServedDomainParams
  ): Promise<ServedDomainData | null>
  // Without the policy texts.
  getServedDomain(
    params: GetServedDomainParams
  ): Promise<ServedDomainData | null>
  // The row with its terms of service and privacy policy.
  getServedDomainWithPolicies(
    params: GetServedDomainParams
  ): Promise<ServedDomainWithPoliciesData | null>
  // Every row, ordered by domain, without the policy texts.
  getServedDomains(): Promise<ServedDomainData[]>
  // Rows whose status is `on`, ordered by domain, without the policy texts.
  getActiveServedDomains(): Promise<ServedDomainData[]>
  // The domains whose row names a plan (`signupPlan`), whatever their status (an
  // env domain's row is stored off), ordered by domain.
  getPaidDomainNames(): Promise<string[]>
  // The domains whose bare handle `actorId` alone may hold (their
  // `blueskyBareHandleActorId`), ordered by domain.
  getBareHandleDomainsForActor(params: { actorId: string }): Promise<string[]>
  // True when a row was removed.
  deleteServedDomain(params: DeleteServedDomainParams): Promise<boolean>
  // Removes the domain with its rules and announcements, in one transaction.
  // True when the domain row was removed.
  deleteServedDomainWithScopes(
    params: DeleteServedDomainParams
  ): Promise<boolean>
  // Local actors (with an account) per domain, for the given domains only.
  // A domain with none is absent from the map. A domain is counted by the
  // same match `getLocalActorsOnDomain` refuses on, so the list's profile
  // count agrees with the refusal.
  countLocalActorsByDomain(
    params: CountLocalActorsByDomainParams
  ): Promise<Record<string, number>>
  // The local account-backed actors whose current handle is on the domain or
  // whose immutable actor id names it (a rename keeps the id), ordered by
  // username then id. These are the actors that block turning the domain off
  // or removing it.
  getLocalActorsOnDomain(
    params: GetLocalActorsOnDomainParams
  ): Promise<LocalActorOnDomain[]>
}
