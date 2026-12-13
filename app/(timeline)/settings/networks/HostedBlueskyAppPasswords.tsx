'use client'

import { Check, Eye, EyeOff } from 'lucide-react'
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
import { useCopyToClipboard } from '@/lib/hooks/useCopyToClipboard'
import { cn } from '@/lib/utils'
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

// A read-only value with the usual Copy button. Where no clipboard works, the
// text is shown and selected for the owner to copy with the keyboard. `secret`
// hides it behind an eye toggle. Below `sm` Copy goes under the box, so the
// whole value fits on a phone.
const CopyField = ({
  id,
  label,
  value,
  secret = false
}: {
  id: string
  label: string
  value: string
  secret?: boolean
}) => {
  const inputRef = useRef<HTMLInputElement>(null)
  const [shown, setShown] = useState(!secret)
  const [note, setNote] = useState('')
  const [selectRequest, setSelectRequest] = useState(0)
  const { copied, copy } = useCopyToClipboard(2000)

  // Selects after the render that showed the value: a browser will not copy
  // out of a password box.
  useEffect(() => {
    if (selectRequest === 0) return
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [selectRequest])

  const copyValue = async () => {
    setNote('')
    if (await copy(value)) return
    setShown(true)
    setNote('Selected — copy it with your keyboard')
    setSelectRequest((current) => current + 1)
  }

  return (
    <FormRow label={label} htmlFor={id}>
      <div className="space-y-1">
        <div className="flex flex-col items-start gap-2 sm:flex-row sm:items-center">
          <div className="relative w-full min-w-0 sm:flex-1">
            <Input
              ref={inputRef}
              id={id}
              readOnly
              type={shown ? 'text' : 'password'}
              autoComplete="off"
              className={cn('font-mono', secret && 'pr-10')}
              value={value}
              onFocus={(event) => event.target.select()}
            />
            {secret ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground absolute top-1/2 right-1 -translate-y-1/2"
                aria-label={`${shown ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
                aria-controls={id}
                onClick={() => {
                  // the keyboard-copy note is about the shown text only
                  setNote('')
                  setShown((current) => !current)
                }}
              >
                {shown ? (
                  <EyeOff className="size-4" aria-hidden />
                ) : (
                  <Eye className="size-4" aria-hidden />
                )}
              </Button>
            ) : null}
          </div>
          <Button
            type="button"
            variant="outline"
            className="shrink-0"
            onClick={() => void copyValue()}
          >
            {copied ? <Check className="size-3" aria-hidden /> : null}
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </div>
        {/* Always mounted, so screen readers announce what is put in it: the
            keyboard-copy note on screen, or "copied" to screen readers only. */}
        <p
          role="status"
          className={cn('text-muted-foreground text-xs', !note && 'sr-only')}
        >
          {note || (copied ? `${label} copied` : '')}
        </p>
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
          secret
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
                hint="The password you sign in to this site with."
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
