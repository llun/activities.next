'use client'

import { ExternalLink } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { FC, ReactNode, useEffect, useState } from 'react'

import {
  type StorageQuote,
  changeExtraStorage,
  quoteExtraStorage
} from '@/lib/client'
import { FormattedTime } from '@/lib/components/formatted-time'
import { Alert } from '@/lib/components/surface/Alert'
import { FramedList, FramedListItem } from '@/lib/components/surface/FramedList'
import { Section } from '@/lib/components/surface/Section'
import { Button } from '@/lib/components/ui/button'
import { Progress } from '@/lib/components/ui/progress'
import { Select } from '@/lib/components/ui/select'
import {
  describePlanPrice,
  formatPlanPrice
} from '@/lib/services/billing/planPrice'
import {
  type BillingInterval,
  MAX_EXTRA_STORAGE_STEPS,
  type PlanPrice
} from '@/lib/services/billing/plans'
import { addPrices } from '@/lib/services/billing/priceTerms'
import { formatFileSize } from '@/lib/utils/formatFileSize'

// A keyboard walks through the choices one by one, and each price is asked
// for at Stripe.
const QUOTE_DELAY_MS = 600

export interface ExtraStorage {
  /** Steps of extra storage the member has now. */
  now: number
  /** The steps the next period is paid for. */
  next: number
  /** How much one step is. */
  stepBytes: number
  interval: BillingInterval
  /** What one step costs; null when Stripe does not say. */
  price: PlanPrice | null
  periodEnd: number
  /** More storage that waits for a payment, on Stripe's page if it has one. */
  pending: { steps: number; url: string | null } | null
  /** Whether more can be bought, or only less be chosen. */
  isSold: boolean
}

interface Props {
  usedBytes: number
  limitBytes: number
  /** Null where there is none and none is sold. */
  extra: ExtraStorage | null
}

// Less was chosen: that has to be taken back before there can be more.
const canAdd = ({ now, next, isSold }: ExtraStorage) =>
  isSold && next >= now && now < MAX_EXTRA_STORAGE_STEPS

interface ItemProps {
  extra: ExtraStorage
  /** What the plan has without any extra. */
  includedBytes: number
  onError: (message: string) => void
}

/** The storage bought on top of the plan, and the way to have more or less. */
const ExtraStorageItem: FC<ItemProps> = ({ extra, includedBytes, onError }) => {
  const { now, next, stepBytes, interval, price, periodEnd, pending, isSold } =
    extra
  const sizeOf = (count: number) => formatFileSize(count * stepBytes)
  const router = useRouter()
  const [choice, setChoice] = useState<number | null>(null)
  const [quote, setQuote] = useState<StorageQuote | null>(null)
  const [isSaving, setIsSaving] = useState(false)
  const [done, setDone] = useState('')

  const steps = choice ?? next
  const isChanged = steps !== next
  const isMore = steps > now

  useEffect(() => {
    if (!isMore || choice === null) return
    let isCurrent = true
    const timer = setTimeout(async () => {
      try {
        const answer = await quoteExtraStorage(choice)
        if (isCurrent) setQuote(answer)
      } catch (caught) {
        if (isCurrent) {
          onError(
            caught instanceof Error
              ? caught.message
              : "Couldn't look up the price"
          )
          setChoice(null)
        }
      }
    }, QUOTE_DELAY_MS)
    return () => {
      isCurrent = false
      clearTimeout(timer)
    }
  }, [choice, isMore, onError])

  const choose = (value: number) => {
    setChoice(value)
    setQuote(null)
    onError('')
    setDone('')
  }

  const save = async () => {
    setIsSaving(true)
    onError('')
    try {
      const url = await changeExtraStorage({
        steps,
        from: now,
        quotedAt: quote?.quotedAt
      })
      if (url) {
        window.location.assign(url)
        return
      }
      setDone(
        isMore ? `You have ${sizeOf(steps)} of extra storage now.` : 'Changed.'
      )
      setChoice(null)
      setQuote(null)
      router.refresh()
    } catch (caught) {
      onError(
        caught instanceof Error
          ? caught.message
          : "Couldn't change your storage"
      )
      // An amount that was refused is not asked for again.
      setQuote(null)
      setChoice(null)
    }
    setIsSaving(false)
  }

  const costOf = (count: number) =>
    price ? describePlanPrice(addPrices(price, count), interval) : null
  const end = <FormattedTime value={periodEnd} />
  const extraOf = (count: number) =>
    count === 0
      ? 'no extra storage'
      : `${sizeOf(count)}, ${costOf(count) ?? 'billed with your plan'}`

  let explanation: ReactNode = null
  if (isChanged && isMore) {
    const { due } = quote ?? {}
    explanation = !quote ? (
      'Looking up the price…'
    ) : (
      <>
        {due && due.amount > 0 ? (
          <>
            You pay {formatPlanPrice(due)} for the time until {end}, and
            then{' '}
          </>
        ) : (
          <>From {end} you pay </>
        )}
        {costOf(steps) ?? 'more'} for {sizeOf(steps)}, together with your plan.
      </>
    )
  } else if (isChanged) {
    explanation = (
      <>
        Nothing to pay now. You keep {sizeOf(now)} until {end}, and then have{' '}
        {extraOf(steps)}.
        {steps < now
          ? ` Your files stay, but nothing new can be uploaded while they take more than ${formatFileSize(includedBytes + steps * stepBytes)}.`
          : ''}
      </>
    )
  } else if (next < now) {
    explanation = (
      <>
        You have {sizeOf(now)} until {end}, and then {extraOf(next)}.
        {isSold && now < MAX_EXTRA_STORAGE_STEPS
          ? ` To have more than ${sizeOf(now)}, first change it back to that.`
          : ''}
      </>
    )
  }

  const due = quote?.due
  // Who gave up all of it would need the price again to have it back.
  const canKeep = isSold || next > 0
  const most = canAdd(extra) ? MAX_EXTRA_STORAGE_STEPS : canKeep ? now : 0
  return (
    <FramedListItem className="space-y-2 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor="extra-storage" className="min-w-0 flex-1 basis-40">
          <span className="block font-medium">Extra storage</span>
          <span className="text-muted-foreground block text-xs">
            {price
              ? `${describePlanPrice(price, interval)} for every ${sizeOf(1)}`
              : `In steps of ${sizeOf(1)}`}
          </span>
        </label>
        <div className="flex min-w-0 grow items-center gap-3 sm:grow-0">
          <Select
            id="extra-storage"
            className="sm:w-48"
            value={steps}
            disabled={
              isSaving || pending !== null || (most === 0 && next === 0)
            }
            onChange={(event) => choose(Number(event.target.value))}
          >
            {Array.from({ length: Math.max(most, next) + 1 }, (_, count) => (
              <option key={count} value={count}>
                {count === 0
                  ? 'None'
                  : [sizeOf(count), costOf(count)].filter(Boolean).join(', ')}
              </option>
            ))}
          </Select>
          <Button
            type="button"
            size="sm"
            variant={isChanged && isMore ? 'default' : 'outline'}
            disabled={!isChanged || isSaving || (isMore && !quote)}
            onClick={() => void save()}
          >
            {isSaving
              ? 'Changing…'
              : isMore && due && due.amount > 0
                ? `Pay ${formatPlanPrice(due)}`
                : 'Change'}
          </Button>
        </div>
      </div>
      {explanation ? (
        <p aria-live="polite" className="text-muted-foreground">
          {explanation}
        </p>
      ) : null}
      {done ? (
        <p role="status" className="text-muted-foreground">
          {done}
        </p>
      ) : null}
    </FramedListItem>
  )
}

/** How full the storage is, and what the member buys on top of the plan. */
export const StorageSection: FC<Props> = ({ usedBytes, limitBytes, extra }) => {
  const [error, setError] = useState('')
  const pending = extra?.pending
  return (
    <>
      {error ? <Alert title={error} /> : null}
      {pending ? (
        <Alert
          tone="warning"
          live={false}
          title={`${formatFileSize((pending.steps - extra.now) * extra.stepBytes)} more storage waits for your payment`}
          action={
            pending.url ? (
              <Button asChild size="sm" variant="outline">
                <a href={pending.url}>
                  Pay
                  <ExternalLink aria-hidden="true" />
                </a>
              </Button>
            ) : undefined
          }
        >
          Your card or bank asks for something first. Without a payment nothing
          changes, and it is called off after a day.
        </Alert>
      ) : null}
      {usedBytes >= limitBytes ? (
        <Alert tone="warning" live={false} title="Your storage is full">
          {extra && !extra.pending && canAdd(extra)
            ? 'Nothing new can be uploaded until you delete something or choose more extra storage below.'
            : 'Nothing new can be uploaded until you delete something.'}
        </Alert>
      ) : null}
      <Section title="Storage">
        <FramedList aria-label="Storage">
          <FramedListItem className="space-y-2 text-sm">
            <div className="flex flex-wrap justify-between gap-x-3">
              <span className="font-medium">Photos, videos and activities</span>
              <span className="text-muted-foreground">
                {formatFileSize(usedBytes)} of {formatFileSize(limitBytes)}
              </span>
            </div>
            <Progress
              aria-label="Storage used"
              value={Math.min(100, (usedBytes / limitBytes) * 100)}
            />
          </FramedListItem>
          {extra ? (
            <ExtraStorageItem
              extra={extra}
              includedBytes={limitBytes - extra.now * extra.stepBytes}
              onError={setError}
            />
          ) : null}
        </FramedList>
      </Section>
    </>
  )
}
