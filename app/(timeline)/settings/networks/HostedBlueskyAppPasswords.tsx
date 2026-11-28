'use client'

import { type FormEvent, useEffect, useRef, useState } from 'react'

import {
  createHostedBlueskyAppPassword,
  revokeHostedBlueskyAppPassword
} from '@/lib/client'
import { Alert } from '@/lib/components/surface/Alert'
import { FormRow } from '@/lib/components/surface/FormRow'
import { Frame } from '@/lib/components/surface/Frame'
import { Badge } from '@/lib/components/ui/badge'
import { Button } from '@/lib/components/ui/button'
import { Input } from '@/lib/components/ui/input'
import { Switch } from '@/lib/components/ui/switch'
import type {
  HostedBlueskyAppPassword,
  HostedBlueskyCreatedAppPassword
} from '@/lib/utils/blueskyHosted'

const errorMessage = (error: unknown) =>
  error instanceof Error && error.message
    ? error.message
    : 'Something went wrong. Please try again.'

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const formatDate = (epochMs: number) => dateFormat.format(new Date(epochMs))

// A read-only value with a Copy button. Without the clipboard API (a plain
// HTTP page, a refused permission) the text is selected for the owner to copy.
const CopyField = ({
  id,
  label,
  value
}: {
  id: string
  label: string
  value: string
}) => {
  const inputRef = useRef<HTMLInputElement>(null)
  const [note, setNote] = useState('')

  const copy = async () => {
    try {
      if (!navigator.clipboard) throw new Error('No clipboard')
      await navigator.clipboard.writeText(value)
      setNote('Copied')
    } catch {
      inputRef.current?.focus()
      inputRef.current?.select()
      setNote('Selected — copy it with your keyboard')
    }
  }

  return (
    <FormRow label={label} htmlFor={id}>
      <div className="space-y-1">
        <div className="flex gap-2">
          <Input
            ref={inputRef}
            id={id}
            readOnly
            className="min-w-0 flex-1 font-mono"
            value={value}
            onFocus={(event) => event.target.select()}
          />
          <Button type="button" variant="outline" onClick={() => void copy()}>
            Copy
          </Button>
        </div>
        {note ? (
          <p className="text-muted-foreground text-xs" aria-live="polite">
            {note}
          </p>
        ) : null}
      </div>
    </FormRow>
  )
}

/**
 * The hosted account card's App passwords part: the list with Revoke, the
 * create form, and the shown-once panel with what the Bluesky app's sign-in
 * screen asks for. Shown while the account is on; with the domain's "Sign in
 * from Bluesky apps" switch off it only lists and revokes.
 */
export const HostedBlueskyAppPasswords = ({
  initialAppPasswords,
  hasPassword,
  canCreate = true
}: {
  initialAppPasswords: HostedBlueskyAppPassword[]
  /** Whether the profile has a site password to confirm with. */
  hasPassword: boolean
  /** Whether the domain's app sign-in switch is on, so new ones can be made. */
  canCreate?: boolean
}) => {
  const [appPasswords, setAppPasswords] = useState(initialAppPasswords)
  const [name, setName] = useState('')
  const [privileged, setPrivileged] = useState(false)
  const [currentPassword, setCurrentPassword] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [created, setCreated] =
    useState<HostedBlueskyCreatedAppPassword | null>(null)
  useEffect(() => {
    setAppPasswords(initialAppPasswords)
  }, [initialAppPasswords])

  const submitCreate = async (event: FormEvent) => {
    event.preventDefault()
    setBusy('create')
    setError('')
    try {
      const next = await createHostedBlueskyAppPassword({
        name: name.trim(),
        privileged,
        ...(hasPassword ? { currentPassword } : {})
      })
      setCreated(next)
      setAppPasswords((current) => [
        {
          name: next.name,
          privileged: next.privileged,
          createdAt: next.createdAt,
          lastUsedAt: null
        },
        ...current
      ])
      setName('')
      setPrivileged(false)
      setCurrentPassword('')
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(null)
    }
  }

  const revoke = async (target: string) => {
    setBusy(`revoke:${target}`)
    setError('')
    try {
      setAppPasswords(await revokeHostedBlueskyAppPassword(target))
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(null)
    }
  }

  if (created) {
    return (
      <Frame form>
        <FormRow label="App password created">
          <p className="min-w-0 break-all text-sm">{created.name}</p>
        </FormRow>
        <CopyField
          id="hosted-bluesky-app-password-provider"
          label="Hosting provider"
          value={created.pdsUrl}
        />
        <CopyField
          id="hosted-bluesky-app-password-username"
          label="Username"
          value={`@${created.handle}`}
        />
        <CopyField
          id="hosted-bluesky-app-password-value"
          label="App password"
          value={created.password}
        />
        <FormRow label="In the Bluesky app">
          <p className="text-sm">
            {
              'Tap Sign in. Under Hosting provider, choose Custom and paste the address. Enter the username and this app password. Tap Next.'
            }
          </p>
        </FormRow>
        <FormRow label="Shown once">
          <div className="space-y-2">
            <p className="text-muted-foreground text-sm">
              This password is shown once. If you lose it, revoke it and create
              another.
            </p>
            <Button type="button" onClick={() => setCreated(null)}>
              Done
            </Button>
          </div>
        </FormRow>
      </Frame>
    )
  }

  return (
    <>
      {error ? <Alert title={error} /> : null}
      <Frame form>
        <FormRow
          label="App passwords"
          hint={
            canCreate
              ? 'Sign in to the Bluesky app with one of these, never your site password.'
              : 'Signing in from Bluesky apps is off on this server. You can still revoke these.'
          }
        >
          {appPasswords.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              No app passwords yet.
            </p>
          ) : (
            <ul className="divide-y" aria-label="App passwords">
              {appPasswords.map((item) => (
                <li
                  key={item.name}
                  className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0 space-y-0.5 text-sm">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="min-w-0 break-all font-medium">
                        {item.name}
                      </span>
                      {item.privileged ? (
                        <Badge tone="info">Direct messages</Badge>
                      ) : null}
                    </div>
                    <p className="text-muted-foreground text-xs">
                      Created {formatDate(item.createdAt)} ·{' '}
                      {item.lastUsedAt
                        ? `Last used ${formatDate(item.lastUsedAt)}`
                        : 'Never used'}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy !== null}
                    aria-label={`Revoke ${item.name}`}
                    onClick={() => void revoke(item.name)}
                  >
                    {busy === `revoke:${item.name}` ? 'Revoking…' : 'Revoke'}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </FormRow>
      </Frame>
      {canCreate ? (
        <Frame form>
          <form onSubmit={(event) => void submitCreate(event)}>
            <FormRow label="Name" htmlFor="hosted-bluesky-app-password-name">
              <Input
                id="hosted-bluesky-app-password-name"
                placeholder="Bluesky on my phone"
                maxLength={64}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </FormRow>
            <FormRow
              label="Allow direct messages"
              htmlFor="hosted-bluesky-app-password-privileged"
              hint="Lets the app read and send your Bluesky chats."
              inline
            >
              {({ describedBy }) => (
                <Switch
                  id="hosted-bluesky-app-password-privileged"
                  aria-describedby={describedBy}
                  checked={privileged}
                  onCheckedChange={setPrivileged}
                />
              )}
            </FormRow>
            {hasPassword ? (
              <FormRow
                label="Current password"
                htmlFor="hosted-bluesky-app-password-current"
                hint="The password you sign in to this site with"
              >
                <Input
                  id="hosted-bluesky-app-password-current"
                  type="password"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                />
              </FormRow>
            ) : null}
            <FormRow label="App password">
              <Button
                type="submit"
                disabled={
                  busy !== null ||
                  name.trim() === '' ||
                  (hasPassword && currentPassword === '')
                }
              >
                {busy === 'create' ? 'Creating…' : 'Create app password'}
              </Button>
            </FormRow>
          </form>
        </Frame>
      ) : null}
    </>
  )
}
