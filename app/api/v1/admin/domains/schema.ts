import { z } from 'zod'

import { ADMIN_DOMAIN_FIELD_LIMITS } from '@/lib/services/domains/adminDomainTypes'
import { DOMAIN_FEATURES } from '@/lib/services/domains/domainFeatures'
import { MAX_DAILY_SIGN_UPS } from '@/lib/services/domains/signUpLimit'
import { BLUESKY_HOSTING_POLICIES } from '@/lib/services/pds/hostingPolicyTypes'
import { normalizeEmail } from '@/lib/utils/normalizeEmail'

// Request bodies of the Admin › Served domains API.

export const AddDomainRequest = z.object({
  domain: z.string().trim().min(1).max(255)
})

// An identity or policy override: trimmed text, or null for "Same as server".
// Blank text is refused rather than read as null, so a cleared field the
// client forgot to switch back to "Same as server" is not saved silently.
const override = (max: number) =>
  z.string().trim().min(1).max(max).nullable().optional()

// A 'listed' profile, bare handle holder or contact profile: `username@domain`, stored lowercase without a leading @.
const profileHandle = z
  .string()
  .trim()
  .max(255)
  .transform((value) => value.replace(/^@/, '').toLowerCase())
  .refine((value) => /^[^@\s]+@[^@\s]+$/.test(value), {
    message: 'Enter a profile as username@domain.'
  })

const IDENTITY_AND_POLICY_KEYS = [
  'name',
  'description',
  'contactEmail',
  'contactProfile',
  'emailFromAddress',
  'termsOfService',
  'privacyPolicy'
] as const

export const UpdateDomainRequest = z
  .object({
    signupsOpen: z.boolean().optional(),
    allowedEmails: z
      .array(z.string().trim().max(255))
      .max(1000)
      .transform((emails) => emails.map(normalizeEmail).filter(Boolean))
      .optional(),
    allowExistingUsers: z.boolean().optional(),
    // The features this domain turns off (the Features box): the whole list,
    // [] or null for none.
    // Repeated values collapse before the length check, not into a 422.
    disabledFeatures: z
      .preprocess(
        (value) => (Array.isArray(value) ? [...new Set(value)] : value),
        z.array(z.enum(DOMAIN_FEATURES)).max(DOMAIN_FEATURES.length)
      )
      .nullable()
      .optional()
      .transform((features) =>
        features
          ? DOMAIN_FEATURES.filter((f) => features.includes(f))
          : features
      ),
    // The Bluesky hosting box: null clears the setting back to the
    // environment's allowlists.
    blueskyHostingPolicy: z
      .enum(BLUESKY_HOSTING_POLICIES)
      .nullable()
      .optional(),
    blueskyHostingAllowEmails: z
      .array(z.string().trim().max(255))
      .max(1000)
      .transform((emails) => emails.map(normalizeEmail).filter(Boolean))
      .nullable()
      .optional(),
    blueskyHostingAllowActors: z
      .array(profileHandle)
      .max(1000)
      .nullable()
      .optional(),
    // The profile that alone may hold this domain's bare handle; null clears
    // it back to an admin's profile on this domain.
    blueskyBareHandleHolder: profileHandle.nullable().optional(),
    // "Sign in from Bluesky apps": null clears it back to the environment's
    // `clientSignIn`.
    blueskyClientSignIn: z.boolean().nullable().optional(),
    // The plan a new account here has to pay for. Only the shared one is sold
    // on a domain of this server; null makes sign-ups free.
    signupPlan: z.literal('shared').nullable().optional(),
    // null goes back to the default.
    signupDailyLimit: z
      .number()
      .int()
      .min(1)
      .max(MAX_DAILY_SIGN_UPS)
      .nullable()
      .optional(),
    name: override(ADMIN_DOMAIN_FIELD_LIMITS.name),
    description: override(ADMIN_DOMAIN_FIELD_LIMITS.description),
    contactEmail: z
      .string()
      .trim()
      .email()
      .max(ADMIN_DOMAIN_FIELD_LIMITS.contactEmail)
      .nullable()
      .optional(),
    contactProfile: profileHandle.nullable().optional(),
    emailFromAddress: z
      .string()
      .trim()
      .email()
      .max(ADMIN_DOMAIN_FIELD_LIMITS.emailFromAddress)
      .nullable()
      .optional(),
    termsOfService: override(ADMIN_DOMAIN_FIELD_LIMITS.termsOfService),
    privacyPolicy: override(ADMIN_DOMAIN_FIELD_LIMITS.privacyPolicy),
    // Turning on or off is its own request: it is never mixed with the
    // settings boxes, so a failed check cannot drop a save.
    status: z.enum(['on', 'off']).optional()
  })
  .refine(
    (value) =>
      value.status === undefined ||
      (value.signupsOpen === undefined &&
        value.allowedEmails === undefined &&
        value.allowExistingUsers === undefined &&
        value.disabledFeatures === undefined &&
        value.blueskyHostingPolicy === undefined &&
        value.blueskyHostingAllowEmails === undefined &&
        value.blueskyHostingAllowActors === undefined &&
        value.blueskyBareHandleHolder === undefined &&
        value.blueskyClientSignIn === undefined &&
        value.signupPlan === undefined &&
        value.signupDailyLimit === undefined &&
        IDENTITY_AND_POLICY_KEYS.every((key) => value[key] === undefined)),
    { message: 'Send status on its own' }
  )
  // 'listed' names its lists, so a save never re-arms lists left from before.
  .refine(
    (value) =>
      value.blueskyHostingPolicy !== 'listed' ||
      (value.blueskyHostingAllowEmails != null &&
        value.blueskyHostingAllowActors != null),
    { message: 'Send the email and profile lists with "listed"' }
  )

/** Whether a parsed body changes any identity or policy field. */
export const hasIdentityOrPolicyFields = (
  value: z.infer<typeof UpdateDomainRequest>
): boolean => IDENTITY_AND_POLICY_KEYS.some((key) => value[key] !== undefined)
