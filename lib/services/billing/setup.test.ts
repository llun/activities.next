import { getConfig } from '@/lib/config'
import type { ServedDomainWithPoliciesData } from '@/lib/database/domains/servedDomain/types'
import { clearPlanPrices } from '@/lib/services/billing/stripe/prices'
import type { Actor } from '@/lib/types/domain/actor'
import { safeRemoteFetch } from '@/lib/utils/safeRemoteFetch'

import { checkPaidSignUpSetup, getPaidSignUpSetup } from './setup'

vi.mock('@/lib/utils/safeRemoteFetch', () => ({ safeRemoteFetch: vi.fn() }))

// Stripe, with one active price a month and one a year.
const answerPrices = (change: object = {}) =>
  vi.mocked(safeRemoteFetch).mockImplementation(
    async ({ url }) =>
      ({
        statusCode: 200,
        body: JSON.stringify({
          active: true,
          unit_amount: 300,
          currency: 'usd',
          recurring: {
            interval: String(url).includes('price_y') ? 'year' : 'month',
            interval_count: 1
          },
          ...change
        })
      }) as Awaited<ReturnType<typeof safeRemoteFetch>>
  )

const contact = {
  id: 'https://pay.example/users/help',
  username: 'help',
  domain: 'pay.example',
  account: { id: 'account-1' }
} as Actor

const databaseWith = (
  row: Partial<ServedDomainWithPoliciesData> | null,
  contactActor: Actor | null = contact
) => ({
  getActorFromId: vi.fn(async ({ id }: { id: string }) =>
    contactActor?.id === id ? contactActor : null
  ),
  getServedDomainWithPolicies: vi.fn(
    async () => row as ServedDomainWithPoliciesData | null
  )
})

const completeRow: Partial<ServedDomainWithPoliciesData> = {
  domain: 'pay.example',
  signupPlan: 'shared',
  contactEmail: 'help@pay.example',
  contactActorId: contact.id,
  emailFromAddress: 'hello@pay.example',
  lastCheckStatus: 'passed',
  termsOfService: 'Terms',
  privacyPolicy: 'Privacy'
}

const missing = async (
  row: Partial<ServedDomainWithPoliciesData> | null,
  contactActor?: Actor | null
): Promise<string[]> => {
  const setup = await getPaidSignUpSetup(
    databaseWith(row, contactActor),
    'pay.example'
  )
  return setup.requirements.filter(({ done }) => !done).map(({ key }) => key)
}

describe('getPaidSignUpSetup', () => {
  const baseConfig = vi.mocked(getConfig)()

  beforeEach(() => {
    vi.mocked(safeRemoteFetch).mockReset()
    answerPrices()
    vi.mocked(getConfig).mockReturnValue({
      ...baseConfig,
      email: {
        type: 'smtp',
        host: 'mail.example',
        serviceFromAddress: 'noreply@pay.example'
      } as NonNullable<typeof baseConfig.email>
    })
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_SECRET_KEY', 'sk_test_1')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_WEBHOOK_SECRET', 'whsec_1')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_SHARED_MONTH', 'price_m')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_SHARED_YEAR', 'price_y')
    vi.stubEnv('ACTIVITIES_BILLING_SHARED_STORAGE_BYTES', '3000')
    vi.stubEnv('ACTIVITIES_CONTENT_CHECK_TEXT_API_KEY', 'text')
    vi.stubEnv('ACTIVITIES_CONTENT_CHECK_IMAGE_ENDPOINT', 'https://image.test')
    vi.stubEnv('ACTIVITIES_CONTENT_CHECK_IMAGE_API_KEY', 'image')
    vi.stubEnv('ACTIVITIES_CONTENT_CHECK_IMAGE_MODEL', 'vision')
    vi.stubEnv('ACTIVITIES_CONTENT_CHECK_HASH_ENDPOINT', 'https://hash.test')
    vi.stubEnv('ACTIVITIES_CONTENT_CHECK_HASH_API_KEY', 'hash')
  })

  afterEach(() => {
    vi.mocked(getConfig).mockReturnValue(baseConfig)
    vi.unstubAllEnvs()
  })

  it('is ready once every part is set up, and not one part sooner', async () => {
    expect(
      await getPaidSignUpSetup(databaseWith(completeRow), 'pay.example')
    ).toMatchObject({ ready: true })
    expect(await missing(completeRow)).toEqual([])

    expect(
      await getPaidSignUpSetup(
        databaseWith({ ...completeRow, emailFromAddress: null }),
        'pay.example'
      )
    ).toMatchObject({ ready: false })
  })

  it('asks Stripe about the prices only when told to check them', async () => {
    const check = async () => {
      clearPlanPrices()
      const { requirements, ready } = await checkPaidSignUpSetup(
        databaseWith(completeRow),
        'pay.example',
        'shared'
      )
      return {
        ready,
        missing: requirements.filter(({ done }) => !done).map(({ key }) => key)
      }
    }
    expect(await missing(completeRow)).toEqual([])
    expect(safeRemoteFetch).not.toHaveBeenCalled()

    expect(await check()).toEqual({ ready: true, missing: [] })
    answerPrices({ active: false })
    expect(await check()).toEqual({ ready: false, missing: ['prices'] })
    vi.mocked(safeRemoteFetch).mockRejectedValue(new Error('down'))
    expect(await check()).toEqual({ ready: false, missing: ['prices'] })
  })

  it.each([
    ['secret-key', 'ACTIVITIES_BILLING_STRIPE_SECRET_KEY'],
    ['webhook-secret', 'ACTIVITIES_BILLING_STRIPE_WEBHOOK_SECRET'],
    ['prices', 'ACTIVITIES_BILLING_STRIPE_PRICE_SHARED_MONTH'],
    ['prices', 'ACTIVITIES_BILLING_STRIPE_PRICE_SHARED_YEAR'],
    ['storage', 'ACTIVITIES_BILLING_SHARED_STORAGE_BYTES'],
    ['text-check', 'ACTIVITIES_CONTENT_CHECK_TEXT_API_KEY'],
    ['image-check', 'ACTIVITIES_CONTENT_CHECK_IMAGE_ENDPOINT'],
    ['image-check', 'ACTIVITIES_CONTENT_CHECK_IMAGE_API_KEY'],
    ['image-check', 'ACTIVITIES_CONTENT_CHECK_IMAGE_MODEL'],
    ['file-check', 'ACTIVITIES_CONTENT_CHECK_HASH_ENDPOINT'],
    ['file-check', 'ACTIVITIES_CONTENT_CHECK_HASH_API_KEY']
  ])('misses %s without %s', async (key, variable) => {
    vi.stubEnv(variable, '')
    expect(await missing(completeRow)).toContain(key)
  })

  it.each([
    ['domain-check', { lastCheckStatus: 'failed' as const }],
    ['terms-of-service', { termsOfService: ' ' }],
    ['privacy-policy', { privacyPolicy: null }],
    ['contact-email', { contactEmail: null }],
    ['contact-profile', { contactActorId: null }],
    ['email-sender', { emailFromAddress: null }],
    // The other plan's prices and size are not set.
    ['prices', { signupPlan: 'domain' as const }],
    ['storage', { signupPlan: 'domain' as const }]
  ])('misses %s when the domain has none', async (key, change) => {
    expect(await missing({ ...completeRow, ...change })).toContain(key)
  })

  it.each([
    ['is gone', null],
    ['is on another domain', { ...contact, domain: 'social.example' }],
    ['is suspended', { ...contact, suspendedAt: 1 }],
    [
      'has moved away',
      { ...contact, movedTo: 'https://llun.test/users/someone' }
    ],
    ['has no account here', { ...contact, account: undefined }]
  ])('misses contact-profile when the profile %s', async (_, actor) => {
    expect(await missing(completeRow, actor as Actor | null)).toEqual([
      'contact-profile'
    ])
  })

  it('takes a trusted host as reachable, which Admin never checks', async () => {
    const row = { ...completeRow, lastCheckStatus: null }
    expect(await missing(row)).toContain('domain-check')
    vi.mocked(getConfig).mockReturnValue({
      ...vi.mocked(getConfig)(),
      host: 'social.example',
      trustedHosts: ['pay.example']
    })
    expect(await missing(row)).not.toContain('domain-check')
  })

  it('asks a domain plan for the file check alone', async () => {
    vi.stubEnv('ACTIVITIES_CONTENT_CHECK_TEXT_API_KEY', '')
    vi.stubEnv('ACTIVITIES_CONTENT_CHECK_IMAGE_API_KEY', '')
    vi.stubEnv('ACTIVITIES_CONTENT_CHECK_HASH_API_KEY', '')
    const keys = await missing({ ...completeRow, signupPlan: 'domain' })
    expect(keys).toContain('file-check')
    expect(keys).not.toContain('text-check')
    expect(keys).not.toContain('image-check')
  })

  it('misses email when the server sends none', async () => {
    vi.mocked(getConfig).mockReturnValue({ ...baseConfig, email: undefined })
    expect(await missing(completeRow)).toContain('email')
  })

  it('misses everything the domain provides without a row', async () => {
    expect(await missing(null)).toEqual([
      'prices',
      'storage',
      'domain-check',
      'terms-of-service',
      'privacy-policy',
      'contact-email',
      'contact-profile',
      'email-sender'
    ])
  })
})
