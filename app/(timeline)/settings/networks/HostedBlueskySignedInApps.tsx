'use client'

import { useEffect, useState } from 'react'

import {
  getHostedBlueskyOAuthApps,
  signOutHostedBlueskyOAuthApp
} from '@/lib/client'
import { Alert } from '@/lib/components/surface/Alert'
import { FormRow } from '@/lib/components/surface/FormRow'
import { SkeletonRows } from '@/lib/components/surface/Skeleton'
import { Button } from '@/lib/components/ui/button'
import type { HostedBlueskyOAuthApp } from '@/lib/utils/blueskyHosted'

const errorMessage = (error: unknown) =>
  error instanceof Error && error.message
    ? error.message
    : 'Something went wrong. Please try again.'

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

/**
 * The hosted account card's Signed-in apps row: the apps allowed with Bluesky
 * sign-in, one per app, each with Sign out (every device, at once). The list
 * loads after the page so an app whose metadata is slow never holds it up.
 */
export const HostedBlueskySignedInApps = () => {
  const [apps, setApps] = useState<HostedBlueskyOAuthApp[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let cancelled = false
    getHostedBlueskyOAuthApps()
      .then((next) => {
        if (!cancelled) setApps(next)
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(errorMessage(caught))
      })
    return () => {
      cancelled = true
    }
  }, [])

  const signOut = async (app: HostedBlueskyOAuthApp) => {
    setBusy(app.clientId)
    setError('')
    setNotice('')
    try {
      await signOutHostedBlueskyOAuthApp(app.clientId)
      setApps(
        (current) =>
          current?.filter((each) => each.clientId !== app.clientId) ?? null
      )
      setNotice(`Signed out of ${app.name}.`)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(null)
    }
  }

  return (
    <FormRow
      label="Signed-in apps"
      hint="Apps you allowed with Bluesky sign-in"
    >
      <div className="space-y-2">
        {apps === null && !error ? (
          <SkeletonRows
            rows={2}
            rowClassName="h-9"
            label="Loading signed-in apps"
          />
        ) : null}
        {apps?.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            No apps signed in yet.
          </p>
        ) : null}
        {apps && apps.length > 0 ? (
          <ul className="divide-y" aria-label="Signed-in apps">
            {apps.map((app) => (
              <li
                key={app.clientId}
                className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
              >
                <div className="min-w-0 space-y-0.5 text-sm">
                  <p className="min-w-0 break-all font-medium">{app.name}</p>
                  <p className="text-muted-foreground break-all text-xs">
                    {app.host} · allowed {dateFormat.format(app.allowedAt)}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy !== null}
                  aria-label={`Sign out of ${app.name}`}
                  onClick={() => void signOut(app)}
                >
                  {busy === app.clientId ? 'Signing out…' : 'Sign out'}
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        {error ? <Alert title={error} /> : null}
        {notice ? (
          <p className="text-muted-foreground text-xs" aria-live="polite">
            {notice}
          </p>
        ) : null}
      </div>
    </FormRow>
  )
}
