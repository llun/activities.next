import type { BillingInterval, BillingPlan } from '@/lib/services/billing/plans'

// Paid plans through Stripe (see docs/environment-variables.md → Paid Plans).
// Read from the environment on every call, at runtime. A missing value is
// null rather than an error: it is a requirement still to be set up, and paid
// sign-up stays closed (lib/services/billing/setup.ts). The secrets are kept out of the memoized `Config`
// object so they cannot be logged with the rest of it.
export type BillingConfig = {
  secretKey: string | null
  webhookSecret: string | null
  /**
   * Whether Stripe sells as the merchant of record (Managed Payments), which
   * takes care of sales tax. Off, the operator is the seller.
   */
  managedPayments: boolean
  /** Stripe price ids. The amounts live in Stripe only. */
  prices: Record<BillingPlan, Record<BillingInterval, string | null>>
  /** The price of one step of extra storage; not sold until both are set. */
  storagePrices: Record<BillingInterval, string | null>
  /** What each plan includes, in bytes. */
  storageBytes: Record<BillingPlan, number | null>
  /** How much one step of extra storage is, in bytes. */
  extraStorageStepBytes: number | null
}

const read = (value: string | undefined): string | null => value?.trim() || null

const readBytes = (value: string | undefined): number | null => {
  const text = read(value)
  const bytes = text && /^\d+$/.test(text) ? Number(text) : 0
  return bytes > 0 && Number.isSafeInteger(bytes) ? bytes : null
}

export const getBillingConfig = (): BillingConfig => ({
  secretKey: read(process.env.ACTIVITIES_BILLING_STRIPE_SECRET_KEY),
  webhookSecret: read(process.env.ACTIVITIES_BILLING_STRIPE_WEBHOOK_SECRET),
  managedPayments:
    read(
      process.env.ACTIVITIES_BILLING_STRIPE_MANAGED_PAYMENTS
    )?.toLowerCase() !== 'false',
  prices: {
    shared: {
      month: read(process.env.ACTIVITIES_BILLING_STRIPE_PRICE_SHARED_MONTH),
      year: read(process.env.ACTIVITIES_BILLING_STRIPE_PRICE_SHARED_YEAR)
    },
    domain: {
      month: read(process.env.ACTIVITIES_BILLING_STRIPE_PRICE_DOMAIN_MONTH),
      year: read(process.env.ACTIVITIES_BILLING_STRIPE_PRICE_DOMAIN_YEAR)
    }
  },
  storagePrices: {
    month: read(process.env.ACTIVITIES_BILLING_STRIPE_PRICE_STORAGE_MONTH),
    year: read(process.env.ACTIVITIES_BILLING_STRIPE_PRICE_STORAGE_YEAR)
  },
  storageBytes: {
    shared: readBytes(process.env.ACTIVITIES_BILLING_SHARED_STORAGE_BYTES),
    domain: readBytes(process.env.ACTIVITIES_BILLING_DOMAIN_STORAGE_BYTES)
  },
  extraStorageStepBytes: readBytes(
    process.env.ACTIVITIES_BILLING_EXTRA_STORAGE_STEP_BYTES
  )
})

/** Whether everything is set to sell extra storage. */
export const isExtraStorageSold = (
  {
    storagePrices: { month, year },
    extraStorageStepBytes
  }: BillingConfig = getBillingConfig()
): boolean => Boolean(month && year && extraStorageStepBytes)
