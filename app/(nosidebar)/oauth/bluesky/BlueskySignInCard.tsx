'use client'

import Link from 'next/link'
import { FC, useEffect, useRef, useState } from 'react'

import {
  AuthCard,
  AuthCardActions,
  AuthCardBody
} from '@/app/(nosidebar)/AuthCard'
import { answerHostedBlueskyOAuthRequest } from '@/lib/client'
import { Alert } from '@/lib/components/surface/Alert'
import { FormRow } from '@/lib/components/surface/FormRow'
import { Avatar, AvatarFallback } from '@/lib/components/ui/avatar'
import { Button } from '@/lib/components/ui/button'
import { RadioGroup, RadioGroupItem } from '@/lib/components/ui/radio-group'
import { describeBlueskyOAuthScopes } from '@/lib/utils/blueskyOAuthScopes'

export interface BlueskySignInAccount {
  did: string
  handle: string | null
  name: string
}

export interface BlueskySignInView {
  client: { name: string; host: string }
  scopes: string[]
  /** Space types' lexicon titles, by NSID, for the Spaces lines. */
  spaceTitles?: Record<string, string>
  /** Space authorities' handles, by DID, for the Spaces lines. */
  spaceAuthorities?: Record<string, string>
  accounts: BlueskySignInAccount[]
  autoApprove: boolean
}

interface Props {
  requestUri: string
  view: BlueskySignInView
  /** Test seam: where the browser goes with the app's answer. */
  navigate?: (url: string) => void
}

const initial = (text: string) =>
  (Array.from(text.trim())[0] ?? '?').toUpperCase()

// The app's mark: its initial on a tile, never its own logo (any app can claim
// any logo, and loading it would show the app's server who is looking).
const AppTile: FC<{ name: string }> = ({ name }) => (
  <div
    aria-hidden="true"
    className="bg-primary-fill text-primary-foreground flex size-12 items-center justify-center rounded-xl text-xl font-semibold"
  >
    {initial(name)}
  </div>
)

const AccountLine: FC<{ account: BlueskySignInAccount }> = ({ account }) => (
  <span className="flex min-w-0 items-center gap-3">
    <Avatar className="size-10" aria-hidden="true">
      <AvatarFallback className="bg-(--skeleton) font-semibold text-avatar-initials dark:bg-input-surface">
        {initial(account.name)}
      </AvatarFallback>
    </Avatar>
    <span className="min-w-0 text-left">
      <span className="block truncate text-sm font-medium">{account.name}</span>
      {account.handle ? (
        <span className="text-muted-foreground block truncate text-xs">
          @{account.handle}
        </span>
      ) : null}
    </span>
  </span>
)

const goTo = (url: string) => window.location.assign(url)

/**
 * The Bluesky sign-in screen (round 7 picture a): who is asking, which hosted
 * account, what the app can and can't do, Deny and Allow. A returning app that
 * asks for nothing new is sent back with a code without the screen.
 */
export const BlueskySignInCard: FC<Props> = ({
  requestUri,
  view,
  navigate = goTo
}) => {
  const { client, accounts } = view
  const [did, setDid] = useState(accounts[0]?.did ?? '')
  const [busy, setBusy] = useState<'allow' | 'deny' | null>(null)
  const [error, setError] = useState('')
  const autoStarted = useRef(false)

  const answer = async (decision: 'allow' | 'deny') => {
    setBusy(decision)
    setError('')
    try {
      navigate(
        await answerHostedBlueskyOAuthRequest(
          decision === 'allow'
            ? { requestUri, decision, did }
            : { requestUri, decision }
        )
      )
    } catch (caught) {
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : 'Something went wrong. Please try again.'
      )
      setBusy(null)
    }
  }

  const skipScreen = view.autoApprove && accounts.length === 1
  useEffect(() => {
    if (!skipScreen || autoStarted.current) return
    autoStarted.current = true
    void answer('allow')
    // Runs once: the answer is the same whatever re-renders in between.
  }, [skipScreen])

  const mark = <AppTile name={client.name} />
  const who = (
    <>
      <span className="text-foreground font-semibold">{client.name}</span> (
      {client.host}) wants to use your Bluesky account.{' '}
      <span className="text-foreground font-semibold">
        Only allow apps you trust.
      </span>
    </>
  )

  if (skipScreen && !error) {
    return (
      <AuthCard
        mark={mark}
        title={`Signing in to ${client.name}…`}
        description={`Taking you back to ${client.host}.`}
      />
    )
  }

  if (accounts.length === 0) {
    return (
      <AuthCard
        mark={mark}
        title={`Sign in to ${client.name}`}
        description={who}
      >
        <AuthCardBody>
          <p className="text-sm">
            You don&apos;t have an active Bluesky account on this server. Create
            one, or turn yours on, in{' '}
            <Link href="/settings/networks" className="underline">
              Settings › Other networks
            </Link>
            , then sign in from the app again.
          </p>
          {error ? <Alert title={error} /> : null}
        </AuthCardBody>
        <AuthCardActions>
          <Button
            variant="outline"
            type="button"
            disabled={busy !== null}
            onClick={() => void answer('deny')}
          >
            {busy === 'deny' ? 'Going back…' : `Back to ${client.name}`}
          </Button>
        </AuthCardActions>
      </AuthCard>
    )
  }

  const { can, spaces, cannot } = describeBlueskyOAuthScopes(view.scopes, {
    spaceTitles: view.spaceTitles,
    spaceAuthorities: view.spaceAuthorities,
    signedInDid: did
  })
  return (
    <AuthCard mark={mark} title={`Sign in to ${client.name}`} description={who}>
      <AuthCardBody>
        <FormRow stacked className="p-0" label="Bluesky account">
          {({ labelledBy }) =>
            accounts.length === 1 ? (
              <AccountLine account={accounts[0]} />
            ) : (
              <RadioGroup
                aria-labelledby={labelledBy}
                value={did}
                onValueChange={setDid}
                disabled={busy !== null}
                className="gap-2"
              >
                {accounts.map((account) => (
                  <label
                    key={account.did}
                    className="flex cursor-pointer items-center gap-3"
                  >
                    <RadioGroupItem
                      value={account.did}
                      aria-label={account.handle ?? account.name}
                    />
                    <AccountLine account={account} />
                  </label>
                ))}
              </RadioGroup>
            )
          }
        </FormRow>
        <div className="space-y-2">
          <h2 className="text-muted-foreground text-sm font-medium">
            {client.name} will be able to
          </h2>
          <ul className="list-disc space-y-1.5 pl-5 text-sm">
            {can.map((line) => (
              <li key={line}>{line}</li>
            ))}
            {spaces.map((line) => (
              <li
                key={`${line.text} ${line.nsid ?? ''}`}
                className="wrap-anywhere"
              >
                {line.text}
                {line.nsid ? (
                  <span className="text-muted-foreground block text-xs break-all">
                    {line.nsid}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground text-xs">{cannot}</p>
        </div>
        {error ? <Alert title={error} /> : null}
      </AuthCardBody>
      <AuthCardActions>
        <div className="flex gap-2">
          <Button
            className="flex-1"
            variant="outline"
            type="button"
            disabled={busy !== null}
            onClick={() => void answer('deny')}
          >
            {busy === 'deny' ? 'Denying…' : 'Deny'}
          </Button>
          <Button
            className="flex-1"
            type="button"
            disabled={busy !== null || !did}
            onClick={() => void answer('allow')}
          >
            {busy === 'allow' ? 'Allowing…' : 'Allow'}
          </Button>
        </div>
      </AuthCardActions>
    </AuthCard>
  )
}
