'use client'

import { useRouter } from 'next/navigation'
import { FC, useCallback, useEffect, useRef, useState } from 'react'

import { refreshBilling } from '@/lib/client'
import { Alert } from '@/lib/components/surface/Alert'
import { BILLING_PATH } from '@/lib/services/billing/plans'

interface Props {
  checkoutId: string
  /** Their first payment: it opens the profile. */
  isNew?: boolean
}

/**
 * Shown to somebody who comes back from paying: asks the server what was paid,
 * as Stripe's own word of it may still be on its way.
 */
export const CheckoutReturn: FC<Props> = ({ checkoutId, isNew = false }) => {
  const router = useRouter()
  const [state, setState] = useState<'checking' | 'waiting' | 'failed'>(
    'checking'
  )
  const askedRef = useRef(false)

  const check = useCallback(async () => {
    setState('checking')
    try {
      if ((await refreshBilling(checkoutId)) !== 'full') {
        // The address keeps the payment's id, so a reload asks again.
        setState('waiting')
        return
      }
    } catch {
      setState('failed')
      return
    }
    if (isNew) {
      // A full load: every page so far was the signed-out one.
      window.location.assign('/')
      return
    }
    router.replace(BILLING_PATH)
    router.refresh()
  }, [checkoutId, isNew, router])

  useEffect(() => {
    if (askedRef.current) return
    askedRef.current = true
    void check()
  }, [check])

  if (state === 'checking') {
    return <Alert tone="info" title="Checking your payment…" />
  }
  if (state === 'failed') {
    return (
      <Alert title="Couldn't check your payment" onRetry={() => void check()}>
        If you paid, there is no need to pay again.
      </Alert>
    )
  }
  return (
    <Alert
      tone="info"
      title="Your payment is not here yet"
      onRetry={() => void check()}
    >
      Some ways to pay, such as a bank transfer, take a few days. If you paid,
      there is no need to pay again.
    </Alert>
  )
}
