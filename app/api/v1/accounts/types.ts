import { z } from 'zod'

import { localUsernameSchema } from '@/lib/services/accounts/localUsername'
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH
} from '@/lib/services/auth/constants'
import { BILLING_INTERVALS } from '@/lib/services/billing/plans'
import { Booleanish } from '@/lib/utils/zodBooleanish'

export const CreateAccountRequest = z.object({
  username: localUsernameSchema,
  name: z.string().trim().max(255).optional(),
  // Normalized to lowercase so casing never creates duplicate accounts or
  // desyncs from case-insensitive lookups. Trim first, then lowercase, then
  // validate format/length on the canonical value.
  email: z.string().trim().toLowerCase().email().max(255),
  password: z.string().trim().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH),
  // The sign-up form's "I agree to the terms of service and privacy policy"
  // checkbox, present only when the domain has either. Optional here so a
  // missing value reaches registerAccount, which decides whether it is needed
  // and answers with Mastodon's ERR_ACCEPTED.
  agreement: Booleanish.optional(),
  // How a sign-up that has to be paid for is charged. Asked by the sign-up form
  // of a domain that sells a plan; no other sign-up has it.
  billing_interval: z.enum(BILLING_INTERVALS).optional(),
  // The page the web form was opened from. Whatever it holds never refuses a
  // sign-up: registerAccount keeps it only if `getReturnPath` does.
  redirectBack: z.string().optional().catch(undefined)
})
export type CreateAccountRequest = z.infer<typeof CreateAccountRequest>
