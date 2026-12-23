import type { BillingAccess } from '@/lib/services/billing/access'
import type { BillingInterval } from '@/lib/services/billing/plans'

export const EXPORT_PATH = '/account/import-export'
export const MOVING_PATH = '/settings/moving'

export interface PausedCardProps {
  logoSrc?: string
  access: BillingAccess
  lapsedAt: number
  /** How the member paid before, and pays again. */
  interval: BillingInterval
}
