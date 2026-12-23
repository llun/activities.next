import type { NextRequest } from 'next/server'

import type { Database } from '@/lib/database/types'
import type { Actor } from '@/lib/types/domain/actor'
import { HttpMethod } from '@/lib/utils/http-headers'
import { HTTP_STATUS, apiResponse } from '@/lib/utils/response'

import type { BillingAccess } from './access'
import { getAccountEntitlements } from './entitlements'

const READING_METHODS = ['GET', 'HEAD', 'OPTIONS']

// What an account that is read-only may still change: its sign-in and its
// settings, what it has read, whom it keeps away, taking something back, and
// everything about leaving or paying. A route that is not here is refused, so a
// new way to publish needs no thought and a new setting has to be added.
const PROFILE_FORM = '/api/v1/accounts/profile'
const ALLOWED_WRITES = [
  // Leaving and paying.
  /^\/api\/v1\/account\/archives$/,
  /^\/api\/v1\/accounts\/(aliases|migration)$/,
  /^\/api\/v1\/actors\/(cancel-deletion|default|delete|switch)$/,
  /^\/api\/v1\/bluesky\/hosted\/move$/,
  /^\/api\/v1\/billing\//,
  // Sign-in and settings.
  /^\/api\/v1\/accounts\/(birthdate|email|email-notifications|email\/verify|navigation-preferences|password|push-notifications|reading-preferences)$/,
  /^\/api\/v1\/emails\/confirmations$/,
  /^\/api\/v1\/push\/(subscribe|subscription)$/,
  // Also under the address the OpenID documents name (next.config.ts).
  /^(\/api)?\/oauth\/userinfo$/,
  // What others may see.
  /^\/api\/v1\/(fitness\/general|gallery\/settings)$/,
  // Reading.
  /^\/api\/v1\/(markers|statuses\/reconcile|gallery\/albums\/membership)$/,
  /^\/api\/v[12]\/notifications(\/.*)?$/,
  /^\/api\/v1\/announcements\/[^/]+\/dismiss$/,
  /^\/api\/v1\/conversations\/[^/]+\/read$/,
  /^\/api\/v1\/statuses\/[^/]+\/(bookmark|bookmark_folder|translate)$/,
  /^\/api\/v1\/bookmark_folders(\/[^/]+)?$/,
  /^\/api\/v[12]\/filters(\/.*)?$/,
  // Keeping others away.
  /^\/api\/v1\/accounts\/[^/]+\/(block|mute|note|remove_from_followers)$/,
  /^\/api\/v1\/statuses\/[^/]+\/(mute|quotes\/[^/]+\/revoke)$/,
  /^\/api\/v1\/follow_requests\/[^/]+\/reject$/,
  /^\/api\/v1\/domain_blocks$/,
  /^\/api\/v1\/reports$/,
  /^\/api\/v1\/held_posts\/[^/]+\/appeal$/,
  // Taking something back.
  /^\/api\/v1\/accounts\/[^/]+\/(unblock|unendorse|unfollow|unmute|unpin)$/,
  /^\/api\/v1\/statuses\/[^/]+\/(unbookmark|unfavourite|unmute|unpin|unreblog|unreact\/[^/]+)$/,
  /^\/api\/v1\/tags\/[^/]+\/(unfeature|unfollow)$/
]

/** Whether the request can be answered whatever the state of the plan. */
export const isAllowedWhenReadOnly = (
  method: string,
  pathname: string
): boolean =>
  READING_METHODS.includes(method) ||
  // Whatever it is, it is gone then.
  method === 'DELETE' ||
  // The settings form, which has the privacy switches and refuses a new name or
  // text itself. The profile editor (PATCH) changes nothing else.
  (method === 'POST' && pathname === PROFILE_FORM) ||
  ALLOWED_WRITES.some((path) => path.test(pathname))

export const isReadOnlyAccess = (access: BillingAccess): boolean =>
  access !== 'full' && access !== 'grace'

/**
 * Whether the account may not post, because its payment stopped. For jobs that
 * publish on somebody's behalf; requests go through `refuseReadOnlyWrite`. An
 * account without a plan is never read-only.
 */
export const isAccountReadOnly = async (
  database: Pick<Database, 'getBillingSubscription'>,
  accountId: string | null | undefined
): Promise<boolean> => {
  if (!accountId) return false
  const { access } = await getAccountEntitlements(database, accountId)
  return isReadOnlyAccess(access)
}

export const READ_ONLY_ERROR =
  'This account is read-only because its plan is not paid. Renew the plan to post again.'

/** The answer to a write of a read-only account; null when it may go ahead. */
export const refuseReadOnlyWrite = async (
  req: NextRequest,
  database: Pick<Database, 'getBillingSubscription'>,
  actor: Actor
): Promise<Response | null> => {
  if (READING_METHODS.includes(req.method)) return null
  if (!(await isAccountReadOnly(database, actor.account?.id))) return null
  if (isAllowedWhenReadOnly(req.method, new URL(req.url).pathname)) return null
  return apiResponse({
    req,
    allowedMethods: [HttpMethod.parse(req.method)],
    data: { error: READ_ONLY_ERROR },
    responseStatusCode: HTTP_STATUS.FORBIDDEN
  })
}
