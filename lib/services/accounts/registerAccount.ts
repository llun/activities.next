import crypto from 'crypto'

import { getConfig } from '@/lib/config'
import { SignUpLimitReachedError } from '@/lib/database/domains/account/types'
import { Database } from '@/lib/database/types'
import { isUniqueConstraintError } from '@/lib/database/utils/isUniqueConstraintError'
import { sendConfirmationEmail } from '@/lib/services/accounts/sendConfirmationEmail'
import { hashPassword } from '@/lib/services/auth/passwordHash'
import type { BillingInterval } from '@/lib/services/billing/plans'
import { getPlanPrices } from '@/lib/services/billing/stripe/prices'
import { resolveDomainIdentity } from '@/lib/services/domains/domainIdentity'
import { resolveSignUpDomain } from '@/lib/services/domains/signUpDomain'
import {
  getAddressSignUpLimit,
  getSignUpWindowStart
} from '@/lib/services/domains/signUpLimit'
import type { WindowCounterResult } from '@/lib/services/gallery/lookups/rateLimit'
import { getLocalActorId } from '@/lib/utils/activitypubId'
import { getReturnPath } from '@/lib/utils/getReturnPath'
import { logger } from '@/lib/utils/logger'
import { isEmailAllowed, normalizeEmail } from '@/lib/utils/normalizeEmail'
import { normalizeUsername } from '@/lib/utils/normalizeUsername'
import { generateKeyPair } from '@/lib/utils/signature'
import { toLoggableError } from '@/lib/utils/toLoggableError'

export type RegisterAccountResult =
  | {
      type: 'success'
      accountId: string
      username: string
      actorId: string
      /** Where to take the person once signed in; absent for Home. */
      returnPath?: string
    }
  | { type: 'registration_closed' }
  // The address made as many accounts here today as one may.
  | { type: 'too_many_sign_ups'; retryAfterSeconds: number }
  | { type: 'email_not_allowed' }
  // The domain has a terms of service or privacy policy and the person did
  // not accept them.
  | { type: 'agreement_required' }
  | {
      type: 'validation_failed'
      details: Record<string, { error: string; description: string }[]>
    }

export interface RegisterAccountParams {
  database: Database
  username: string
  email: string
  password: string
  name?: string | null
  /**
   * The served host the sign-up arrived on (`headerHost`). The first actor is
   * created on it, under that domain's sign-up settings (see
   * `resolveSignUpDomain`). Omitted, it is the primary host.
   */
  host?: string | null
  /**
   * Whether the person accepted the sign-up domain's terms of service and
   * privacy policy. Required (true) whenever that domain has either; checked
   * here so no caller can create an account without it.
   */
  agreement?: boolean
  /** How the person wants to pay, when the domain sells a plan. */
  billingInterval?: BillingInterval
  /**
   * Counts the sign-up against the address it comes from, on a domain that
   * takes only so many accounts a day. Asked last, so that a form with
   * mistakes does not count. The routes always pass it.
   */
  checkAddressLimit?: (params: {
    domain: string
    limit: number
  }) => Promise<WindowCounterResult>
  /**
   * The page the person signed up from, as they sent it. Checked here
   * (`getReturnPath`) and dropped for an account that has to pay: its first
   * page is Home, which leads to the pay page.
   */
  returnPath?: string
}

export const registerAccount = async ({
  database,
  username: rawUsername,
  email: rawEmail,
  password,
  name,
  host,
  agreement,
  billingInterval,
  checkAddressLimit,
  returnPath: requestedReturnPath
}: RegisterAccountParams): Promise<RegisterAccountResult> => {
  const config = getConfig()
  const signUpDomain = await resolveSignUpDomain(database, host ?? config.host)

  if (!signUpDomain.open) {
    return { type: 'registration_closed' }
  }
  // Nobody could pay for the account while Stripe does not offer the plan.
  if (signUpDomain.plan && !(await getPlanPrices(signUpDomain.plan))) {
    return { type: 'registration_closed' }
  }

  // The policies of the domain the account is created on, as the sign-up
  // page shows them. With neither set there is nothing to agree to.
  const identity = await resolveDomainIdentity(database, signUpDomain.domain)
  if (
    (identity.termsOfService || identity.privacyPolicy) &&
    agreement !== true
  ) {
    return { type: 'agreement_required' }
  }

  // Normalize once at the service boundary so the allow-list check, the
  // existence pre-checks, the DB insert, and the confirmation email all see the
  // same canonical (lowercased) address — even when this service is called
  // directly rather than through the request schema. See normalizeEmail.
  const email = normalizeEmail(rawEmail)
  // Same reasoning for the username, and the same reason to do it here rather
  // than trust the request schema: the taken-check, the insert and the actor id
  // returned below must all see one canonical handle. See normalizeUsername.
  const username = normalizeUsername(rawUsername)
  const domain = signUpDomain.domain

  if (!isEmailAllowed(signUpDomain.allowEmails, email)) {
    return { type: 'email_not_allowed' }
  }

  const [isAccountExists, isUsernameExists] = await Promise.all([
    database.isAccountExists({ email }),
    database.isUsernameExists({ username, domain })
  ])

  const errorDetails: Record<string, { error: string; description: string }[]> =
    {}

  if (isAccountExists) {
    errorDetails.email = [
      { error: 'ERR_TAKEN', description: 'Email is already taken' }
    ]
  }

  if (isUsernameExists) {
    errorDetails.username = [
      { error: 'ERR_TAKEN', description: 'Username is already taken' }
    ]
  }

  if (Object.keys(errorDetails).length > 0) {
    return { type: 'validation_failed', details: errorDetails }
  }

  if (signUpDomain.dailyLimit !== null && checkAddressLimit) {
    const byAddress = await checkAddressLimit({
      domain,
      limit: getAddressSignUpLimit(signUpDomain.dailyLimit)
    })
    if (!byAddress.allowed) {
      return {
        type: 'too_many_sign_ups',
        retryAfterSeconds: byAddress.retryAfterSeconds
      }
    }
  }

  const [keyPair, passwordHash] = await Promise.all([
    generateKeyPair(config.secretPhase),
    hashPassword(password)
  ])

  const returnPath = signUpDomain.plan
    ? undefined
    : getReturnPath(requestedReturnPath)

  const verificationCode = config.email
    ? crypto.randomBytes(32).toString('base64url')
    : null

  // The isAccountExists/isUsernameExists pre-checks above resolve the common
  // case with field-specific 422s, but two concurrent registrations can still
  // race past them and collide on the DB unique constraint. Map that collision
  // back to the same validation_failed result instead of letting it surface as
  // a 500.
  let accountId: string
  try {
    accountId = await database.createAccount({
      domain,
      email,
      username,
      name: name || null,
      privateKey: keyPair.privateKey,
      publicKey: keyPair.publicKey,
      passwordHash,
      verificationCode,
      plan: signUpDomain.plan,
      billingInterval,
      signUpLimit:
        signUpDomain.dailyLimit === null
          ? null
          : { max: signUpDomain.dailyLimit, since: getSignUpWindowStart() }
    })
  } catch (error) {
    if (error instanceof SignUpLimitReachedError) {
      return { type: 'registration_closed' }
    }
    if (isUniqueConstraintError(error)) {
      // createAccount inserts both an account (unique email) and an actor
      // (unique username+domain), so the collision can be on either field.
      // Re-run the existence checks to report the field(s) that are actually
      // taken rather than parsing backend-specific constraint text.
      const [emailTaken, usernameTaken] = await Promise.all([
        database.isAccountExists({ email }),
        database.isUsernameExists({ username, domain })
      ])
      const details: Record<string, { error: string; description: string }[]> =
        {}
      if (emailTaken) {
        details.email = [
          { error: 'ERR_TAKEN', description: 'Email is already taken' }
        ]
      }
      if (usernameTaken) {
        details.username = [
          { error: 'ERR_TAKEN', description: 'Username is already taken' }
        ]
      }
      // A constraint fired but neither lookup confirms a duplicate (an
      // unexpected unique column): fall back to a generic email collision so
      // the caller still gets a 422 rather than a 500.
      if (Object.keys(details).length === 0) {
        details.email = [
          { error: 'ERR_TAKEN', description: 'Email is already taken' }
        ]
      }
      return { type: 'validation_failed', details }
    }
    throw error
  }

  if (verificationCode) {
    try {
      await sendConfirmationEmail({
        database,
        recipient: email,
        verificationCode,
        actorDomain: domain,
        returnPath
      })
    } catch (error) {
      logger.error(
        { to: email, err: toLoggableError(error) },
        'Fail to send email'
      )
    }
  }

  // createAccount derives the local actor id deterministically from
  // domain/username (getLocalActorId), so recompute it here instead of issuing
  // an extra lookup — it is guaranteed to match the actor just created and is
  // the id OAuthGuard resolves the request actor from.
  const actorId = getLocalActorId({ domain, username })

  return { type: 'success', accountId, username, actorId, returnPath }
}
