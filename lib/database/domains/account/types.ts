// Parameter and result types of the account domain (accounts, their sessions,
// actors minted for them, e-mail change and password reset).
// lib/types/database/operations.ts re-exports them, so existing imports keep
// working.
import type { BillingInterval, BillingPlan } from '@/lib/services/billing/plans'
import type { Account } from '@/lib/types/domain/account'
import type { Actor } from '@/lib/types/domain/actor'
import type { Session } from '@/lib/types/domain/session'

export type IsAccountExistsParams = { email: string }
export type IsUsernameExistsParams = { username: string; domain: string }
export type CreateAccountParams = {
  email: string
  username: string
  name?: string | null
  passwordHash: string
  verificationCode?: string | null
  domain: string
  privateKey: string
  publicKey: string
  // The plan the account has to pay for: it is then created unapproved, with
  // its pending plan row. Absent or null for a free sign-up.
  plan?: BillingPlan | null
  // How the person chose to pay for it, when they were asked.
  billingInterval?: BillingInterval | null
  // Refuses with SignUpLimitReachedError when this many accounts already
  // signed up on the domain since `since` (epoch ms); absent for no limit.
  signUpLimit?: { max: number; since: number } | null
}
export type CountSignUpsParams = {
  // As stored in `accounts.signUpDomain` (normalizeServedDomainChoice).
  domain: string
  // Epoch milliseconds.
  since: number
}
export type GetAccountFromIdParams = { id: string }
export type GetAccountFromEmailParams = { email: string }
export type VerifyAccountParams = {
  verificationCode: string
}
export type CreateAccountSessionParams = {
  accountId: string
  token: string
  expireAt: number
  actorId?: string | null
}
export type GetAccountAllSessionsParams = {
  accountId: string
}
export type DeleteAccountSessionByIdParams = {
  // Only a session this account owns is deleted; anything else matches nothing.
  accountId: string
  id: string
}
export type DeleteOtherAccountSessionsParams = {
  accountId: string
  // The session to keep (the device making the request). Every other session
  // for the account is revoked.
  exceptToken: string
}

export type SetSessionActorIdByTokenParams = {
  // The better-auth session's `token` column, as the session cookie resolves it.
  token: string
  actorId: string
}
export type GetAccountPasskeysParams = { accountId: string }
// A passkey the account registered, without its key material.
export type AccountPasskey = {
  id: string
  name: string | null
  // The domain it was registered on; null for one created before
  // multi-domain support.
  rpID: string | null
  deviceType: string
  backedUp: boolean
  // Epoch milliseconds, on both backends.
  createdAt: number
  aaguid: string | null
}

export type CreateActorForAccountParams = {
  accountId: string
  username: string
  domain: string
  privateKey: string
  publicKey: string
  // Refuses with ProfileLimitReachedError when the account already has this
  // many profiles; absent for no limit.
  maxProfiles?: number | null
}

export class SignUpLimitReachedError extends Error {
  constructor() {
    super('The domain takes no more sign-ups for now')
    this.name = 'SignUpLimitReachedError'
  }
}

export class ProfileLimitReachedError extends Error {
  constructor() {
    super('The account already has as many profiles as it may')
    this.name = 'ProfileLimitReachedError'
  }
}
export type GetActorsForAccountParams = { accountId: string }
export type SetDefaultActorParams = { accountId: string; actorId: string }

export type RequestEmailChangeParams = {
  accountId: string
  newEmail: string
  emailChangeCode: string
  // The password hash the caller verified before asking for the change. The
  // write matches it too (compare-and-swap), so a password reset that lands
  // between the check and the write makes this match nothing instead of
  // overwriting the reset's hash.
  expectedPasswordHash: string
}
export type VerifyEmailChangeParams = {
  accountId?: string
  emailChangeCode: string
}
export type RequestPasswordResetParams = {
  email: string
  passwordResetCode: string | null
  expiresAt?: number | null
  // When set, the code is written only if the account has no live code issued
  // within this many milliseconds; otherwise nothing is written and the call
  // returns false. The check is a predicate on the UPDATE, so concurrent
  // requests cannot each slip past it.
  cooldownMs?: number
}
export type ValidatePasswordResetCodeParams = {
  passwordResetCode: string
}
export type ResetPasswordWithCodeParams = {
  accountId?: string
  passwordResetCode: string
  newPasswordHash: string
}
export type ChangePasswordParams = {
  accountId: string
  newPasswordHash: string
  // The password hash the caller verified before asking for the change. The
  // write matches it too (compare-and-swap), so a password reset that lands
  // between the check and the write makes this match nothing instead of
  // overwriting the reset's hash.
  expectedPasswordHash: string
  // Revoke every user-delegated OAuth token the account holds, across all of
  // its actors, in the same transaction. Sessions are always revoked.
  signOutApps: boolean
}
export type RepointUnconfirmedAccountEmailParams = {
  accountId: string
  email: string
  // A freshly minted code for the NEW address.
  //
  // This method is for one job — moving an account that is still awaiting
  // confirmation onto a different address — and it is named for that job
  // because the write is only correct there. It replaces every proof the
  // account had about its OLD address: the code, `emailVerified`, `verifiedAt`
  // and `emailVerifiedAt` all move together, because each of them proves
  // control of the address it was set for and none may outlive it.
  //
  // The UPDATE is predicated on the account still being pending
  // (`verificationCode` non-empty and not marked `emailVerified`), so an
  // account confirmed concurrently is not re-pointed. The re-read account is
  // returned so the caller can distinguish "no such account" (null) from
  // "no longer pending" (isAccountConfirmationPending false).
  //
  // So do NOT reach for this to change a CONFIRMED account's address. It would
  // strip that account's verification and leave it unable to sign in
  // (`requireEmailVerification` reads `emailVerified`) and unable to resend
  // (`POST /api/v1/emails/confirmations` requires an outstanding code) — an
  // unrecoverable state that nothing flags, because
  // `isAccountConfirmationPending` reads a code that is no longer set. The
  // confirmed-user flow is `requestEmailChange`/`verifyEmailChange`, which
  // proves the new address before moving anything.
  verificationCode: string
}
export type UpdateAccountNameParams = {
  accountId: string
  name: string | null
}
export type UpdateAccountImageParams = {
  accountId: string
  iconUrl: string | null
}
// The private birth date, as `YYYY-MM-DD` text. Deliberately not on the domain
// `Account` type: it must never reach a profile, an API entity or a federated
// object, so it is read and written only through these two methods.
export type GetAccountBirthDateParams = { accountId: string }
export type UpdateAccountBirthDateParams = {
  accountId: string
  birthDate: string | null
}

export interface AccountDatabase {
  isAccountExists(params: IsAccountExistsParams): Promise<boolean>
  isUsernameExists(params: IsUsernameExistsParams): Promise<boolean>

  createAccount(params: CreateAccountParams): Promise<string>
  // The accounts that signed up on `domain` after `since` and still exist.
  countSignUps(params: CountSignUpsParams): Promise<number>
  getAccountFromId(params: GetAccountFromIdParams): Promise<Account | null>
  getAccountFromEmail(
    params: GetAccountFromEmailParams
  ): Promise<Account | null>
  verifyAccount(params: VerifyAccountParams): Promise<Account | null>

  createAccountSession(params: CreateAccountSessionParams): Promise<void>
  getAccountAllSessions(params: GetAccountAllSessionsParams): Promise<Session[]>
  // Deletes the session with this row id when it belongs to `accountId`, and
  // returns how many rows were deleted (0 for an unknown or foreign id).
  deleteAccountSessionById(
    params: DeleteAccountSessionByIdParams
  ): Promise<number>
  // Revoke every session for the account except `exceptToken`. Returns the
  // number of sessions revoked.
  deleteOtherAccountSessions(
    params: DeleteOtherAccountSessionsParams
  ): Promise<number>
  // Point the session with this token at `actorId`, so the OAuth consent step
  // picks up the actor the account switched to when it mints access tokens.
  // Returns how many sessions were updated (0 for an unknown token).
  setSessionActorIdByToken(
    params: SetSessionActorIdByTokenParams
  ): Promise<number>

  // The account's passkeys, oldest first.
  getAccountPasskeys(
    params: GetAccountPasskeysParams
  ): Promise<AccountPasskey[]>

  createActorForAccount(params: CreateActorForAccountParams): Promise<string>
  getActorsForAccount(params: GetActorsForAccountParams): Promise<Actor[]>
  // False when the account has no such profile, or it is being deleted.
  setDefaultActor(params: SetDefaultActorParams): Promise<boolean>

  // False when the account's password hash no longer matches the one the
  // caller verified (a concurrent reset won), so nothing was written.
  requestEmailChange(params: RequestEmailChangeParams): Promise<boolean>
  verifyEmailChange(params: VerifyEmailChangeParams): Promise<Account | null>
  requestPasswordReset(params: RequestPasswordResetParams): Promise<boolean>
  validatePasswordResetCode(
    params: ValidatePasswordResetCodeParams
  ): Promise<string | null>
  resetPasswordWithCode(
    params: ResetPasswordWithCodeParams
  ): Promise<Account | null>
  // False when the account's password hash no longer matches the one the
  // caller verified (a concurrent reset won), so nothing was written.
  changePassword(params: ChangePasswordParams): Promise<boolean>
  repointUnconfirmedAccountEmail(
    params: RepointUnconfirmedAccountEmailParams
  ): Promise<Account | null>
  updateAccountName(params: UpdateAccountNameParams): Promise<void>
  updateAccountImage(params: UpdateAccountImageParams): Promise<void>
  getAccountBirthDate(params: GetAccountBirthDateParams): Promise<string | null>
  updateAccountBirthDate(params: UpdateAccountBirthDateParams): Promise<void>
}
