import {
  type Expression,
  type ExpressionBuilder,
  type SqlBool,
  sql
} from 'kysely'

import { isLocalActorAt } from '@/lib/database/kysely/visibility/localActor'

/**
 * Whose local profiles a view shows on the domain it is asked on. A paid
 * domain (`domains.signupPlan`) is a server of its own to its visitors: `only`
 * is that domain; every other domain leaves the paid ones out (`except`). Null
 * means no domain sells a plan and nothing is filtered. Domains are normalised
 * and compared with the domain of the profile's current handle.
 * `getLocalDomainScope` (lib/services/domains/localScope.ts) builds it.
 */
export type LocalDomainScope = { only: string } | { except: string[] }

// oxlint-disable-next-line typescript/no-explicit-any -- any alias of actors
type AnyBuilder = ExpressionBuilder<any, any>

// Never NULL, so it can be negated: an actor without a domain is not on any.
const domainAt = (alias: string) =>
  sql<string>`coalesce(lower(${sql.ref(`${alias}.domain`)}), '')`

/** A profile this server hosts that belongs to the other side of the scope. */
export const isActorOutOfScope = (
  eb: AnyBuilder,
  alias: string,
  scope: LocalDomainScope
) =>
  'only' in scope
    ? eb.and([isLocalActorAt(eb, alias), eb(domainAt(alias), '<>', scope.only)])
    : eb(domainAt(alias), 'in', scope.except)

/**
 * The profiles a list of this server's own shows: on a paid domain only that
 * domain's profiles, so no remote one either; elsewhere everyone who is not on
 * a paid domain.
 */
export const isActorListedInScope = (
  eb: AnyBuilder,
  alias: string,
  scope: LocalDomainScope
) =>
  'only' in scope
    ? eb.and([isLocalActorAt(eb, alias), eb(domainAt(alias), '=', scope.only)])
    : eb.not(isActorOutOfScope(eb, alias, scope))

const statusAuthorExists = (
  eb: AnyBuilder,
  test: (author: AnyBuilder) => Expression<SqlBool>
) =>
  eb.exists(
    eb
      .selectFrom('actors as scope_authors')
      .select(sql.lit(1).as('one'))
      .whereRef('scope_authors.id', '=', 'statuses.actorId')
      .where((author) => test(author))
  )

/** `isActorOutOfScope` for the author of `statuses`. */
export const isStatusOutOfScope = (eb: AnyBuilder, scope: LocalDomainScope) =>
  statusAuthorExists(eb, (author) =>
    isActorOutOfScope(author, 'scope_authors', scope)
  )

/** `isActorListedInScope` for the author of `statuses`. */
export const isStatusListedInScope = (
  eb: AnyBuilder,
  scope: LocalDomainScope
) =>
  'only' in scope
    ? statusAuthorExists(eb, (author) =>
        isActorListedInScope(author, 'scope_authors', scope)
      )
    : eb.not(isStatusOutOfScope(eb, scope))
