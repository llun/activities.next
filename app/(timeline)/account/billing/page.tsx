import { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { getAuthLogoSrc } from '@/app/(nosidebar)/getAuthLogoSrc'
import { MAIN_CONTENT_ID } from '@/lib/components/layout/mainContent'
import { PageHeader } from '@/lib/components/page-header'
import { FramedList, FramedListItem } from '@/lib/components/surface/FramedList'
import { Section } from '@/lib/components/surface/Section'
import { Progress } from '@/lib/components/ui/progress'
import { getBillingConfig } from '@/lib/config/billing'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getAccountPlan } from '@/lib/services/billing/accountPlan'
import { UNPAID_SIGN_UP_MS } from '@/lib/services/billing/lapse'
import { PLAN_LIMITS } from '@/lib/services/billing/plans'
import {
  getMemberPrice,
  getPlanPrices
} from '@/lib/services/billing/stripe/prices'
import { checkQuotaAvailable } from '@/lib/services/medias/quota'
import { formatFileSize } from '@/lib/utils/formatFileSize'
import { getPayingActorFromSession } from '@/lib/utils/getActorFromSession'

import { CheckoutReturn } from './CheckoutReturn'
import { MembershipSection } from './MembershipSection'
import { PayCard } from './PayCard'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Plan & payment'
}

interface Props {
  searchParams: Promise<{ checkout?: string | string[] }>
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
            `${profiles}, with ${formatFileSize(limits.storageBytes)} for photos and videos`,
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
  const [price, { used, limit }, actors] = await Promise.all([
    isStripe && plan.providerSubscriptionId && plan.lapsedAt === null
      ? getMemberPrice(plan.providerSubscriptionId)
      : null,
    checkQuotaAvailable(database, actor, 0),
    database.getActorsForAccount({ accountId: account.id })
  ])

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
        price={price}
        hasPaymentPage={isStripe && Boolean(plan.providerCustomerId)}
      />
      <Section title="What your plan includes">
        <FramedList aria-label="What your plan includes">
          <FramedListItem className="space-y-2 text-sm">
            <div className="flex flex-wrap justify-between gap-x-3">
              <span className="font-medium">Photos, videos and activities</span>
              <span className="text-muted-foreground">
                {formatFileSize(used)} of {formatFileSize(limit)}
              </span>
            </div>
            <Progress
              aria-label="Storage used"
              value={Math.min(100, (used / limit) * 100)}
            />
          </FramedListItem>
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
