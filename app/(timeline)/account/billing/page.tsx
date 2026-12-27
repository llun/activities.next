import { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { getAuthLogoSrc } from '@/app/(nosidebar)/getAuthLogoSrc'
import { MAIN_CONTENT_ID } from '@/lib/components/layout/mainContent'
import { PageHeader } from '@/lib/components/page-header'
import { FramedList, FramedListItem } from '@/lib/components/surface/FramedList'
import { Section } from '@/lib/components/surface/Section'
import { getBillingConfig } from '@/lib/config/billing'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { canChangeExtraStorage } from '@/lib/services/billing/access'
import { getAccountPlan } from '@/lib/services/billing/accountPlan'
import { UNPAID_SIGN_UP_MS } from '@/lib/services/billing/lapse'
import { PLAN_LIMITS, type PlanPrice } from '@/lib/services/billing/plans'
import { addPrices, getPriceForMember } from '@/lib/services/billing/priceTerms'
import {
  type MemberCharges,
  getMemberCharges,
  getPlanPrices,
  getStoragePrices
} from '@/lib/services/billing/stripe/prices'
import { checkQuotaAvailable, getQuotaLimit } from '@/lib/services/medias/quota'
import { formatFileSize } from '@/lib/utils/formatFileSize'
import { getPayingActorFromSession } from '@/lib/utils/getActorFromSession'

import { CheckoutReturn } from './CheckoutReturn'
import { MembershipSection } from './MembershipSection'
import { PayCard } from './PayCard'
import { type ExtraStorage, StorageSection } from './StorageSection'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Plan & payment'
}

interface Props {
  searchParams: Promise<{ checkout?: string | string[] }>
}

// The plan and the extra storage are one payment. Null when it is not known.
const getNextPayment = (
  charges: MemberCharges | null,
  extraSteps: number
): PlanPrice | null => {
  if (!charges) return null
  const { plan, storageStep } = charges
  if (extraSteps > 0 && !storageStep) return null
  return addPrices(plan, 1, storageStep, extraSteps)
}

/**
 * Where a member sees and pays for the plan. For an account that has not paid
 * yet it is the only page there is: the sign-in and every page that asks for
 * one lead here (through Home), and the layouts treat it as signed out.
 */
const Page = async ({ searchParams }: Props) => {
  const database = getDatabase()
  if (!database) throw new Error('Failed to load database')

  const session = await getServerAuthSession()
  const actor = await getPayingActorFromSession(database, session)
  if (!actor?.account) return redirect('/auth/signin')
  const { account } = actor
  const plan = await getAccountPlan(database, account.id)
  if (!plan) return redirect('/')

  const { checkout } = await searchParams
  const checkoutId = typeof checkout === 'string' && checkout ? checkout : null
  const { extraStorageStepBytes } = getBillingConfig()
  const limits = PLAN_LIMITS[plan.plan]
  const profiles = `${limits.maxProfiles} ${limits.maxProfiles === 1 ? 'profile' : 'profiles'}`

  if (plan.access === 'unpaid') {
    return (
      <main
        id={MAIN_CONTENT_ID}
        className="mx-auto w-full max-w-md px-4 py-8 outline-none sm:py-12"
      >
        <PayCard
          logoSrc={await getAuthLogoSrc()}
          handle={`@${actor.username}@${actor.domain}`}
          interval={plan.billingInterval}
          prices={await getPlanPrices(plan.plan)}
          included={[
            `${profiles}, with ${formatFileSize(await getQuotaLimit(database, account.id))} for photos and videos`,
            ...(plan.plan === 'shared'
              ? ['Public posts are checked before they go out']
              : []),
            'Cancel any time'
          ]}
          keptUntil={account.createdAt + UNPAID_SIGN_UP_MS}
          statementName={getBillingConfig().managedPayments ? 'LINK.COM' : null}
          checkoutId={checkoutId}
        />
      </main>
    )
  }

  const isStripe = plan.provider === 'stripe'
  const [charges, storagePrices, { used, limit }, actors] = await Promise.all([
    isStripe && plan.providerSubscriptionId && plan.lapsedAt === null
      ? getMemberCharges(plan.providerSubscriptionId)
      : null,
    getStoragePrices(),
    checkQuotaAvailable(database, actor, 0),
    database.getActorsForAccount({ accountId: account.id })
  ])
  const interval = plan.billingInterval
  const hasExtraStorage = plan.extraStorage > 0 || plan.nextExtraStorage > 0
  // Who has some may pay the price of before. Without Stripe's answer none is
  // named, rather than one that may not be theirs.
  const isNewPrice = charges !== null || !hasExtraStorage
  const newPrice = isNewPrice && interval ? storagePrices?.[interval] : null
  const storagePrice =
    charges?.storageStep ??
    (newPrice ? getPriceForMember(newPrice, charges?.plan ?? null) : null)
  const extraStorage: ExtraStorage | null =
    interval &&
    extraStorageStepBytes !== null &&
    plan.currentPeriodEnd !== null &&
    canChangeExtraStorage(plan) &&
    (storagePrices || hasExtraStorage)
      ? {
          now: plan.extraStorage,
          next: plan.nextExtraStorage,
          stepBytes: extraStorageStepBytes,
          interval,
          price: storagePrice,
          periodEnd: plan.currentPeriodEnd,
          pending: charges?.pendingStorage ?? null,
          isSold: storagePrices !== null
        }
      : null

  return (
    <div className="space-y-6">
      <PageHeader
        title="Plan & payment"
        description={`Your ${actor.domain} membership. It covers every profile on this account.`}
      />
      {checkoutId ? <CheckoutReturn checkoutId={checkoutId} /> : null}
      <MembershipSection
        serverName={actor.domain}
        plan={{
          access: plan.access,
          status: plan.status,
          provider: plan.provider,
          billingInterval: plan.billingInterval,
          currentPeriodEnd: plan.currentPeriodEnd,
          cancelAtPeriodEnd: plan.cancelAtPeriodEnd,
          lapsedAt: plan.lapsedAt
        }}
        price={charges?.plan ?? null}
        nextPayment={getNextPayment(charges, plan.nextExtraStorage)}
        hasPaymentPage={isStripe && Boolean(plan.providerCustomerId)}
      />
      <StorageSection
        usedBytes={used}
        limitBytes={limit}
        extra={extraStorage}
      />
      <Section title="What your plan includes">
        <FramedList aria-label="What your plan includes">
          <FramedListItem className="flex flex-wrap justify-between gap-x-3 text-sm">
            <span className="font-medium">Profiles</span>
            <span className="text-muted-foreground">
              {actors.length} of {limits.maxProfiles}
            </span>
          </FramedListItem>
          <FramedListItem className="flex flex-wrap justify-between gap-x-3 text-sm">
            <span className="font-medium">Largest photo, largest video</span>
            <span className="text-muted-foreground">
              {formatFileSize(limits.maxImageBytes)},{' '}
              {formatFileSize(limits.maxVideoBytes)}
            </span>
          </FramedListItem>
        </FramedList>
      </Section>
    </div>
  )
}

export default Page
