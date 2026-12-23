import { getConfig } from '@/lib/config'
import { getBillingConfig } from '@/lib/config/billing'
import { getContentChecksConfig } from '@/lib/config/contentChecks'
import type { Database } from '@/lib/database/types'
import { canBeDomainContact } from '@/lib/services/domains/contactProfile'
import { getEnvDomainKind } from '@/lib/services/domains/envDomains'

/**
 * Everything that has to be set up before a domain takes paid sign-ups. A
 * step that adds a part of paid hosting adds its requirement here.
 */
export type PaidSignUpRequirement =
  | 'secret-key'
  | 'webhook-secret'
  | 'prices'
  | 'checkout'
  | 'file-check'
  | 'text-check'
  | 'image-check'
  | 'email'
  | 'domain-check'
  | 'terms-of-service'
  | 'privacy-policy'
  | 'contact-email'
  | 'contact-profile'
  | 'email-sender'

export type PaidSignUpSetup = {
  // Every requirement in the order an admin meets them.
  requirements: { key: PaidSignUpRequirement; done: boolean }[]
  ready: boolean
}

/**
 * What is done and what is missing for paid sign-ups on `domain`, whose row
 * names the plan (`signupPlan`). Until `ready`, visitors are shown nothing
 * about paid plans: `resolveSignUpDomain` keeps sign-ups there closed. The
 * terms, privacy policy, contacts and sender address have to be the domain's
 * own, because the server's do not cover what a paying member buys.
 */
export const getPaidSignUpSetup = async (
  database: Pick<Database, 'getServedDomainWithPolicies' | 'getActorFromId'>,
  domain: string
): Promise<PaidSignUpSetup> => {
  const row = await database.getServedDomainWithPolicies({ domain })
  const billing = getBillingConfig()
  const checks = getContentChecksConfig()
  const prices = row?.signupPlan ? billing.prices[row.signupPlan] : null

  const contact = row?.contactActorId
    ? await database.getActorFromId({ id: row.contactActorId })
    : null

  const requirements: PaidSignUpSetup['requirements'] = [
    { key: 'secret-key', done: Boolean(billing.secretKey) },
    { key: 'webhook-secret', done: Boolean(billing.webhookSecret) },
    { key: 'prices', done: Boolean(prices?.month && prices.year) },
    // Payments work, but there is no page to sign up and pay on yet, so no
    // configuration can open paid sign-ups.
    { key: 'checkout', done: false },
    // Every file is looked up; what is posted on a shared domain is read too.
    { key: 'file-check', done: Boolean(checks.hash) },
    ...(row?.signupPlan === 'shared'
      ? ([
          { key: 'text-check', done: Boolean(checks.text) },
          { key: 'image-check', done: Boolean(checks.image) }
        ] as const)
      : []),
    { key: 'email', done: Boolean(getConfig().email) },
    // Admin checks only the domains it added: a concrete ACTIVITIES_TRUSTED_HOSTS
    // entry is wired up by whoever runs the server.
    {
      key: 'domain-check',
      done:
        row?.lastCheckStatus === 'passed' ||
        (row !== null && getEnvDomainKind(domain) === 'env')
    },
    { key: 'terms-of-service', done: Boolean(row?.termsOfService?.trim()) },
    { key: 'privacy-policy', done: Boolean(row?.privacyPolicy?.trim()) },
    { key: 'contact-email', done: Boolean(row?.contactEmail?.trim()) },
    {
      key: 'contact-profile',
      done: row !== null && canBeDomainContact(contact, row.domain)
    },
    { key: 'email-sender', done: Boolean(row?.emailFromAddress?.trim()) }
  ]
  return { requirements, ready: requirements.every(({ done }) => done) }
}
