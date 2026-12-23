'use client'

import { useEffect, useState } from 'react'

/** Opens one of Stripe's pages, whose address the server has to ask for. */
export const useBillingRedirect = (getUrl: () => Promise<string>) => {
  const [isOpening, setIsOpening] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    // Back from Stripe, the browser may show this page as it was left.
    const reset = () => setIsOpening(false)
    window.addEventListener('pageshow', reset)
    return () => window.removeEventListener('pageshow', reset)
  }, [])

  const open = async () => {
    if (isOpening) return
    setIsOpening(true)
    setError('')
    try {
      window.location.assign(await getUrl())
    } catch (caught) {
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : "Couldn't open the payment page"
      )
      setIsOpening(false)
    }
  }

  return { open, isOpening, error }
}
