import type { Selectable, SqlBool } from 'kysely'
import { sql } from 'kysely'
import { randomUUID } from 'node:crypto'

import { escapeLikePattern } from '@/lib/database/domains/search/rows'
import type {
  CountLocalActorsByDomainParams,
  CreateServedDomainParams,
  DeleteServedDomainParams,
  DomainCheckResult,
  GetLocalActorsOnDomainParams,
  GetServedDomainParams,
  LocalActorOnDomain,
  ServedDomainData,
  ServedDomainWithPoliciesData,
  UpdateServedDomainParams
} from '@/lib/database/domains/servedDomain/types'
import { type Db, inTransaction } from '@/lib/database/kysely'
import type { Domains } from '@/lib/database/kysely/db'
import { isLocalActor } from '@/lib/database/kysely/visibility/localActor'
import type { BillingPlan } from '@/lib/services/billing/plans'
import { parseDisabledFeatures } from '@/lib/services/domains/domainFeatures'
import type { BlueskyHostingPolicy } from '@/lib/services/pds/hostingPolicyTypes'
import { logger } from '@/lib/utils/logger'

// Null when the stored value is not a JSON array of strings: an empty list
// would mean "anyone may sign up", so the caller closes sign-ups instead (fail
// closed).
const parseEmails = (value: string | null | undefined): string[] | null => {
  try {
    const parsed: unknown = JSON.parse(value ?? '')
    if (
      Array.isArray(parsed) &&
      parsed.every((item): item is string => typeof item === 'string')
    ) {
      return parsed
    }
  } catch {
    // Logged below.
  }
  return null
}

// A hosting list column: null when not set, an empty list when the stored
// value cannot be read (fail closed: 'listed' then allows nobody).
const parseHostingList = (
  value: string | null | undefined
): string[] | null => {
  if (value === null || value === undefined) return null
  const parsed = parseEmails(value)
  return parsed ?? []
}

// An unrecognised stored value fails closed to 'nobody', not to the env lists.
const parseHostingPolicy = (
  value: string | null | undefined
): BlueskyHostingPolicy | null => {
  if (value == null || value === '') return null
  return value === 'listed' || value === 'everyone' ? value : 'nobody'
}

const parseCheck = (
  value: string | null | undefined
): DomainCheckResult | null => {
  if (!value) return null
  try {
    const parsed = JSON.parse(value) as DomainCheckResult
    return parsed && typeof parsed === 'object' && Array.isArray(parsed.items)
      ? parsed
      : null
  } catch {
    return null
  }
}

// Every column but the policy texts: the lists and the served-domain snapshot
// (reloaded every 30 s) read only these.
const SERVED_DOMAIN_COLUMNS = [
  'id',
  'domain',
  'status',
  'name',
  'description',
  'contactEmail',
  'contactActorId',
  'emailFromAddress',
  'disabledFeatures',
  'signupsOpen',
  'allowedEmails',
  'allowExistingUsers',
  'signupPlan',
  'signupDailyLimit',
  'blueskyHostingPolicy',
  'blueskyHostingAllowEmails',
  'blueskyHostingAllowActors',
  'blueskyBareHandleActorId',
  'blueskyClientSignIn',
  'lastCheckedAt',
  'lastCheckStatus',
  'lastCheckResult',
  'createdAt',
  'updatedAt'
] as const

type ServedDomainRow = Pick<
  Selectable<Domains>,
  (typeof SERVED_DOMAIN_COLUMNS)[number]
>

const toServedDomain = (row: ServedDomainRow): ServedDomainData => {
  const allowedEmails = parseEmails(row.allowedEmails)
  if (!allowedEmails) {
    logger.error({
      message: 'Unreadable allowedEmails on a domains row; sign-ups closed',
      domain: row.domain
    })
  }
  return {
    id: row.id,
    domain: row.domain,
    status: row.status === 'on' ? 'on' : 'off',
    name: row.name ?? null,
    description: row.description ?? null,
    contactEmail: row.contactEmail ?? null,
    contactActorId: row.contactActorId ?? null,
    emailFromAddress: row.emailFromAddress ?? null,
    disabledFeatures: parseDisabledFeatures(row.disabledFeatures),
    signupsOpen: Boolean(allowedEmails && row.signupsOpen),
    allowedEmails,
    allowExistingUsers: Boolean(row.allowExistingUsers),
    signupPlan: (row.signupPlan ?? null) as BillingPlan | null,
    signupDailyLimit: row.signupDailyLimit ?? null,
    blueskyHostingPolicy: parseHostingPolicy(row.blueskyHostingPolicy),
    blueskyHostingAllowEmails: parseHostingList(row.blueskyHostingAllowEmails),
    blueskyHostingAllowActors: parseHostingList(row.blueskyHostingAllowActors),
    blueskyBareHandleActorId: row.blueskyBareHandleActorId ?? null,
    // SQLite hands booleans back as 0/1.
    blueskyClientSignIn:
      row.blueskyClientSignIn == null ? null : Boolean(row.blueskyClientSignIn),
    lastCheckedAt: row.lastCheckedAt ?? null,
    lastCheckStatus:
      row.lastCheckStatus === 'passed' || row.lastCheckStatus === 'failed'
        ? row.lastCheckStatus
        : null,
    lastCheckResult: parseCheck(row.lastCheckResult),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  }
}

const toDate = (value: number | null | undefined) =>
  value === null || value === undefined ? null : new Date(value)

// The identity and policy columns a create or update was given, as Kysely
// values; absent keys are left out so the row keeps what it has.
const identityValues = ({
  name,
  description,
  contactEmail,
  contactActorId,
  emailFromAddress,
  disabledFeatures,
  termsOfService,
  termsOfServiceUpdatedAt,
  privacyPolicy,
  privacyPolicyUpdatedAt
}: CreateServedDomainParams | UpdateServedDomainParams) => ({
  ...(name !== undefined ? { name } : null),
  ...(description !== undefined ? { description } : null),
  ...(contactEmail !== undefined ? { contactEmail } : null),
  ...(contactActorId !== undefined ? { contactActorId } : null),
  ...(emailFromAddress !== undefined ? { emailFromAddress } : null),
  ...(disabledFeatures !== undefined
    ? {
        disabledFeatures: disabledFeatures?.length
          ? JSON.stringify(disabledFeatures)
          : null
      }
    : null),
  ...(termsOfService !== undefined ? { termsOfService } : null),
  ...(termsOfServiceUpdatedAt !== undefined
    ? { termsOfServiceUpdatedAt: toDate(termsOfServiceUpdatedAt) }
    : null),
  ...(privacyPolicy !== undefined ? { privacyPolicy } : null),
  ...(privacyPolicyUpdatedAt !== undefined
    ? { privacyPolicyUpdatedAt: toDate(privacyPolicyUpdatedAt) }
    : null)
})

// The Bluesky hosting columns a create or update was given, as Kysely values;
// absent keys are left out so the row keeps what it has.
const hostingValues = ({
  blueskyHostingPolicy,
  blueskyHostingAllowEmails,
  blueskyHostingAllowActors,
  blueskyBareHandleActorId,
  blueskyClientSignIn
}: CreateServedDomainParams | UpdateServedDomainParams) => ({
  ...(blueskyBareHandleActorId !== undefined
    ? { blueskyBareHandleActorId }
    : null),
  ...(blueskyHostingPolicy !== undefined ? { blueskyHostingPolicy } : null),
  ...(blueskyClientSignIn !== undefined ? { blueskyClientSignIn } : null),
  ...(blueskyHostingAllowEmails !== undefined
    ? {
        blueskyHostingAllowEmails: blueskyHostingAllowEmails
          ? JSON.stringify(blueskyHostingAllowEmails)
          : null
      }
    : null),
  ...(blueskyHostingAllowActors !== undefined
    ? {
        blueskyHostingAllowActors: blueskyHostingAllowActors
          ? JSON.stringify(blueskyHostingAllowActors)
          : null
      }
    : null)
})

export const getServedDomain = async (
  db: Db,
  { domain }: GetServedDomainParams
): Promise<ServedDomainData | null> => {
  const row = await db
    .selectFrom('domains')
    .select(SERVED_DOMAIN_COLUMNS)
    .where('domain', '=', domain)
    .limit(1)
    .executeTakeFirst()
  return row ? toServedDomain(row) : null
}

export const getServedDomainWithPolicies = async (
  db: Db,
  { domain }: GetServedDomainParams
): Promise<ServedDomainWithPoliciesData | null> => {
  const row = await db
    .selectFrom('domains')
    .select([
      ...SERVED_DOMAIN_COLUMNS,
      'termsOfService',
      'termsOfServiceUpdatedAt',
      'privacyPolicy',
      'privacyPolicyUpdatedAt'
    ])
    .where('domain', '=', domain)
    .limit(1)
    .executeTakeFirst()
  if (!row) return null
  return {
    ...toServedDomain(row),
    termsOfService: row.termsOfService ?? null,
    termsOfServiceUpdatedAt: row.termsOfServiceUpdatedAt ?? null,
    privacyPolicy: row.privacyPolicy ?? null,
    privacyPolicyUpdatedAt: row.privacyPolicyUpdatedAt ?? null
  }
}

// Ends the Bluesky app and OAuth sessions of every hosted repo on the domain,
// and its pending OAuth requests; their app passwords stay for when app sign-in
// is turned back on.
const deletePdsSessionsForDomain = async (trx: Db, domain: string) => {
  await trx
    .deleteFrom('pds_sessions')
    .where('did', 'in', (eb) =>
      eb.selectFrom('pds_repos').select('did').where('domain', '=', domain)
    )
    .execute()
  // Approvals first: a code exchange takes that row's lock before it adds a
  // session (createApprovedPdsOAuthSession), so none lands after this.
  await trx
    .deleteFrom('pds_oauth_authorized_clients')
    .where('did', 'in', (eb) =>
      eb.selectFrom('pds_repos').select('did').where('domain', '=', domain)
    )
    .execute()
  await trx
    .deleteFrom('pds_oauth_sessions')
    .where('did', 'in', (eb) =>
      eb.selectFrom('pds_repos').select('did').where('domain', '=', domain)
    )
    .execute()
  await trx
    .deleteFrom('pds_oauth_requests')
    .where('domain', '=', domain)
    .execute()
}

export const createServedDomain = async (
  db: Db,
  params: CreateServedDomainParams
): Promise<ServedDomainData> => {
  if (params.endPdsSessions) {
    return inTransaction(db, async (trx) => {
      const created = await createServedDomain(trx, {
        ...params,
        endPdsSessions: false
      })
      await deletePdsSessionsForDomain(trx, params.domain)
      return created
    })
  }
  const {
    domain,
    status = 'off',
    signupsOpen = false,
    allowedEmails = [],
    allowExistingUsers = false,
    signupPlan = null,
    signupDailyLimit = null,
    check = null
  } = params
  const currentTime = new Date()
  await db
    .insertInto('domains')
    .values({
      id: randomUUID(),
      domain,
      status,
      name: null,
      ...identityValues(params),
      ...hostingValues(params),
      signupsOpen,
      allowedEmails: JSON.stringify(allowedEmails),
      allowExistingUsers,
      signupPlan,
      signupDailyLimit,
      lastCheckedAt: check ? currentTime : null,
      lastCheckStatus: check ? (check.passed ? 'passed' : 'failed') : null,
      lastCheckResult: check ? JSON.stringify(check) : null,
      createdAt: currentTime,
      updatedAt: currentTime
    })
    .execute()
  const created = await getServedDomain(db, { domain })
  if (!created) throw new Error(`Domain ${domain} was not created`)
  return created
}

export const updateServedDomain = async (
  db: Db,
  params: UpdateServedDomainParams
): Promise<ServedDomainData | null> => {
  if (params.endPdsSessions) {
    return inTransaction(db, async (trx) => {
      const updated = await updateServedDomain(trx, {
        ...params,
        endPdsSessions: false
      })
      if (updated) await deletePdsSessionsForDomain(trx, params.domain)
      return updated
    })
  }
  const {
    domain,
    status,
    signupsOpen,
    allowedEmails,
    allowExistingUsers,
    signupPlan,
    signupDailyLimit,
    check
  } = params
  const currentTime = new Date()
  const { numUpdatedRows } = await db
    .updateTable('domains')
    .set({
      ...(status !== undefined ? { status } : null),
      ...identityValues(params),
      ...hostingValues(params),
      ...(signupsOpen !== undefined ? { signupsOpen } : null),
      ...(allowedEmails !== undefined
        ? { allowedEmails: JSON.stringify(allowedEmails) }
        : null),
      ...(allowExistingUsers !== undefined ? { allowExistingUsers } : null),
      ...(signupPlan !== undefined ? { signupPlan } : null),
      ...(signupDailyLimit !== undefined ? { signupDailyLimit } : null),
      ...(check !== undefined
        ? {
            lastCheckedAt: currentTime,
            lastCheckStatus: check.passed ? 'passed' : 'failed',
            lastCheckResult: JSON.stringify(check)
          }
        : null),
      updatedAt: currentTime
    })
    .where('domain', '=', domain)
    .executeTakeFirst()
  if (Number(numUpdatedRows) === 0) return null
  return getServedDomain(db, { domain })
}

export const getServedDomains = async (db: Db): Promise<ServedDomainData[]> => {
  const rows = await db
    .selectFrom('domains')
    .select(SERVED_DOMAIN_COLUMNS)
    .orderBy('domain', 'asc')
    .execute()
  return rows.map(toServedDomain)
}

export const getActiveServedDomains = async (
  db: Db
): Promise<ServedDomainData[]> => {
  const rows = await db
    .selectFrom('domains')
    .select(SERVED_DOMAIN_COLUMNS)
    .where('status', '=', 'on')
    .orderBy('domain', 'asc')
    .execute()
  return rows.map(toServedDomain)
}

export const deleteServedDomain = async (
  db: Db,
  { domain }: DeleteServedDomainParams
): Promise<boolean> => {
  const { numDeletedRows } = await db
    .deleteFrom('domains')
    .where('domain', '=', domain)
    .executeTakeFirst()
  return Number(numDeletedRows) > 0
}

// Removes the domain row together with the rules and announcements scoped to
// it (and their reactions and reads) in one transaction, so a failure leaves
// nothing half-removed. True when the domain row was removed.
export const deleteServedDomainWithScopes = (
  db: Db,
  { domain }: DeleteServedDomainParams
): Promise<boolean> =>
  inTransaction(db, async (trx) => {
    const announcementIds = trx
      .selectFrom('announcements')
      .select('id')
      .where('domain', '=', domain)
    await trx
      .deleteFrom('announcement_reactions')
      .where('announcementId', 'in', announcementIds)
      .execute()
    await trx
      .deleteFrom('announcement_reads')
      .where('announcementId', 'in', announcementIds)
      .execute()
    await trx.deleteFrom('announcements').where('domain', '=', domain).execute()
    await trx
      .deleteFrom('instance_rules')
      .where('domain', '=', domain)
      .execute()
    const { numDeletedRows } = await trx
      .deleteFrom('domains')
      .where('domain', '=', domain)
      .executeTakeFirst()
    return Number(numDeletedRows) > 0
  })

// The two ways a local actor can use a domain: as its current handle's
// domain, or as the host of its immutable actor id (`https://<domain>/users/…`
// — the id survives a rename, so a renamed-away actor still blocks its old
// domain, and a renamed-onto actor blocks its new one from the id as well).
// Case-folded both ways, with the domain escaped for LIKE.
const usesDomain = (normalized: string) =>
  sql<SqlBool>`(lower(${sql.ref('domain')}) = ${normalized} or lower(${sql.ref('id')}) like ${`https://${escapeLikePattern(normalized)}/users/%`} escape '\\')`

export const getLocalActorsOnDomain = async (
  db: Db,
  { domain }: GetLocalActorsOnDomainParams
): Promise<LocalActorOnDomain[]> => {
  const normalized = domain.trim().toLowerCase()
  if (!normalized) return []
  return db
    .selectFrom('actors')
    .select(['id', 'username', 'domain'])
    .$narrowType<{ id: string; username: string; domain: string }>()
    .where('accountId', 'is not', null)
    .where(isLocalActor)
    .where(usesDomain(normalized))
    .orderBy('username', 'asc')
    .orderBy('id', 'asc')
    .execute()
}

export const countLocalActorsByDomain = async (
  db: Db,
  { domains }: CountLocalActorsByDomainParams
): Promise<Record<string, number>> => {
  if (domains.length === 0) return {}
  // One count per domain, on the same match the refusal uses, so the list's
  // profile count never disagrees with what turning the domain off would be
  // refused for. A domain with none stays absent from the map.
  const counts: Record<string, number> = {}
  for (const domain of domains) {
    const normalized = domain.trim().toLowerCase()
    if (!normalized) continue
    const row = await db
      .selectFrom('actors')
      .select((eb) => eb.fn.countAll<number>().as('total'))
      .where('accountId', 'is not', null)
      .where(isLocalActor)
      .where(usesDomain(normalized))
      .executeTakeFirst()
    const total = Number(row?.total ?? 0)
    if (total > 0) counts[normalized] = total
  }
  return counts
}

export const getPaidDomainNames = async (db: Db): Promise<string[]> => {
  const rows = await db
    .selectFrom('domains')
    .select('domain')
    .where('signupPlan', 'is not', null)
    .orderBy('domain', 'asc')
    .execute()
  return rows.map((row) => row.domain)
}

export const getBareHandleDomainsForActor = async (
  db: Db,
  { actorId }: { actorId: string }
): Promise<string[]> => {
  const rows = await db
    .selectFrom('domains')
    .select('domain')
    .where('blueskyBareHandleActorId', '=', actorId)
    .orderBy('domain', 'asc')
    .execute()
  return rows.map((row) => row.domain)
}

export const servedDomainQueries = {
  createServedDomain,
  updateServedDomain,
  getServedDomain,
  getServedDomainWithPolicies,
  getServedDomains,
  getActiveServedDomains,
  getPaidDomainNames,
  getBareHandleDomainsForActor,
  deleteServedDomain,
  deleteServedDomainWithScopes,
  countLocalActorsByDomain,
  getLocalActorsOnDomain
}
