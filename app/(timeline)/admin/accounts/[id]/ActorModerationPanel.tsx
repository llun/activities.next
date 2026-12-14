'use client'

import {
  ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState
} from 'react'

import {
  adminApproveAccount,
  adminDeleteAccount,
  adminEnableAccount,
  adminRejectAccount,
  adminUnsensitiveAccount,
  adminUnsilenceAccount,
  adminUnsuspendAccount,
  getAdminAccount,
  performAdminAccountAction
} from '@/lib/client'
import { Alert } from '@/lib/components/surface/Alert'
import { FormRow } from '@/lib/components/surface/FormRow'
import { Frame } from '@/lib/components/surface/Frame'
import { SkeletonRows } from '@/lib/components/surface/Skeleton'
import { Badge } from '@/lib/components/ui/badge'
import { Button } from '@/lib/components/ui/button'
import { ConfirmDialog } from '@/lib/components/ui/confirm-dialog'
import { Input } from '@/lib/components/ui/input'
import type { AdminAccount } from '@/lib/types/mastodon/admin/account'

interface Props {
  // The Mastodon account id — the same id the account entities carry
  // (getClientActorId(actor)).
  actorId: string
  username: string
  /**
   * The profile belongs to the signed-in admin's own account: the actions that
   * restrict it are not offered (the server refuses them too).
   */
  isOwnAccount?: boolean
  /** The actor's summary at the top of its box. */
  children?: ReactNode
}

const ActionButton = ({
  label,
  onClick,
  disabled,
  destructive
}: {
  label: string
  onClick: () => void
  disabled: boolean
  destructive?: boolean
}) => (
  <Button
    type="button"
    variant="outline"
    size="sm"
    onClick={onClick}
    disabled={disabled}
    className={
      destructive
        ? 'border-destructive/40 text-destructive-text hover:bg-destructive/10 hover:text-destructive-text'
        : undefined
    }
  >
    {label}
  </Button>
)

// The actions that restrict or remove an account ask first.
type Question =
  'suspend' | 'silence' | 'sensitive' | 'disable' | 'reject' | 'delete'

export const ActorModerationPanel = ({
  actorId,
  username,
  isOwnAccount = false,
  children
}: Props) => {
  const [account, setAccount] = useState<AdminAccount | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [removed, setRemoved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [question, setQuestion] = useState<Question>('suspend')
  const [asking, setAsking] = useState(false)
  const [typedHandle, setTypedHandle] = useState('')
  const handleInputId = useId()
  const ask = (next: Question) => {
    setQuestion(next)
    setTypedHandle('')
    setAsking(true)
  }

  const load = useCallback(async () => {
    try {
      setAccount(await getAdminAccount(actorId))
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load')
    } finally {
      setLoading(false)
    }
  }, [actorId])

  useEffect(() => {
    load()
  }, [load])

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed')
    } finally {
      setBusy(false)
    }
  }

  // Reject deletes the account synchronously, so re-fetching it would 404:
  // `confirmed(…, true)` marks it removed instead of reloading.
  // Runs a confirmed action from the dialog: a failure throws, so the dialog
  // stays open and shows it.
  const confirmed = async (fn: () => Promise<unknown>, removing = false) => {
    setError(null)
    await fn()
    setAsking(false)
    if (removing) setRemoved(true)
    else await load()
  }

  const handle = `@${username}`
  const questions: Record<
    Question,
    {
      title: string
      description: string
      confirmLabel: string
      destructive: boolean
      run: () => Promise<unknown>
      removing?: boolean
    }
  > = {
    suspend: {
      title: `Suspend ${handle}?`,
      description:
        'They can’t sign in or post, and their profile and posts are hidden. You can unsuspend them later.',
      confirmLabel: 'Suspend',
      destructive: true,
      run: () => performAdminAccountAction({ id: actorId, type: 'suspend' })
    },
    silence: {
      title: `Silence ${handle}?`,
      description:
        'Their posts are hidden from everyone who doesn’t follow them. You can unsilence them later.',
      confirmLabel: 'Silence',
      destructive: true,
      run: () => performAdminAccountAction({ id: actorId, type: 'silence' })
    },
    sensitive: {
      title: `Mark media from ${handle} as sensitive?`,
      description:
        'Their media is hidden behind a content warning. You can stop this later.',
      confirmLabel: 'Mark media as sensitive',
      destructive: false,
      run: () => performAdminAccountAction({ id: actorId, type: 'sensitive' })
    },
    disable: {
      title: `Disable login for ${handle}?`,
      description:
        'They are signed out everywhere and can’t sign in until you enable login again.',
      confirmLabel: 'Disable login',
      destructive: true,
      run: () => performAdminAccountAction({ id: actorId, type: 'disable' })
    },
    reject: {
      title: `Reject ${handle}?`,
      description:
        'The sign-up is refused and the account is deleted. This can’t be undone.',
      confirmLabel: 'Reject',
      destructive: true,
      run: () => adminRejectAccount(actorId),
      removing: true
    },
    delete: {
      title: `Delete ${handle} permanently?`,
      description:
        'The profile, its posts and its media are deleted for good. This can’t be undone.',
      confirmLabel: 'Delete permanently',
      destructive: true,
      run: () => adminDeleteAccount(actorId)
    }
  }
  const asked = questions[question]

  // After Reject the controls (and the button that opened the dialog) are
  // gone: focus goes to the removed notice instead of falling to the page.
  const removedRef = useRef<HTMLDivElement>(null)
  const dialog = (
    <ConfirmDialog
      open={asking}
      returnFocusRef={removed ? removedRef : undefined}
      title={asked.title}
      description={asked.description}
      confirmLabel={asked.confirmLabel}
      destructive={asked.destructive}
      confirmDisabled={question === 'delete' && typedHandle.trim() !== username}
      onCancel={() => setAsking(false)}
      onConfirm={() => confirmed(asked.run, asked.removing)}
    >
      {question === 'delete' ? (
        <FormRow
          stacked
          className="p-0"
          label={`Type ${username} to confirm`}
          htmlFor={handleInputId}
        >
          <Input
            id={handleInputId}
            value={typedHandle}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setTypedHandle(event.target.value)}
          />
        </FormRow>
      ) : null}
    </ConfirmDialog>
  )

  // The actor's box, with the moderation controls under a rule. A status or
  // failure is an Alert card above the box, never inside it.
  const box = (controls?: ReactNode) => (
    <Frame className="space-y-4 px-4 py-3">
      {children}
      {controls ? <div className="border-t pt-4">{controls}</div> : null}
    </Frame>
  )

  if (removed) {
    return (
      <div
        ref={removedRef}
        tabIndex={-1}
        className="space-y-3 focus:outline-none"
      >
        <Alert tone="success" title="Account rejected and removed." />
        {box()}
        {dialog}
      </div>
    )
  }

  const retry = () => {
    setLoading(true)
    void load()
  }

  // Every state is the same stack (an Alert slot, then the box), so the box
  // stays mounted as it changes.
  if (loading && !account) {
    return (
      <div className="space-y-3">
        {null}
        {box(
          <SkeletonRows
            rows={1}
            rowClassName="h-8"
            label="Loading moderation state"
          />
        )}
      </div>
    )
  }
  if (!account) {
    return (
      <div className="space-y-3">
        <Alert
          title={error ?? 'Moderation state unavailable'}
          onRetry={retry}
        />
        {box()}
      </div>
    )
  }

  // A non-null role means the actor is account-backed on this instance (the
  // serializer emits null role only for account-less remote actors) — mirroring
  // the API's `Boolean(account)` local gate. This is correct even for a local
  // actor served on a secondary domain, whose `domain` is non-null. Login-scoped
  // actions (disable/enable, approve/reject) apply only to these local actors;
  // remote actors support suspend/silence/sensitize.
  const isLocal = account.role !== null
  // An admin never restricts their own account: it would lock them out.
  const restrictable = !isOwnAccount

  return (
    <div className="space-y-3">
      {error ? <Alert title={error} /> : null}
      {box(
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-muted-foreground">
              @{username} moderation
            </span>
            {account.suspended ? (
              <Badge tone="destructive">Suspended</Badge>
            ) : null}
            {account.silenced ? (
              <Badge tone="destructive">Silenced</Badge>
            ) : null}
            {account.sensitized ? (
              <Badge tone="destructive">Media marked sensitive</Badge>
            ) : null}
            {account.disabled ? (
              <Badge tone="destructive">Disabled</Badge>
            ) : null}
            {isLocal && !account.approved ? (
              <Badge tone="warning">Pending</Badge>
            ) : null}
          </div>

          <div className="flex flex-wrap gap-2">
            {account.suspended ? (
              <ActionButton
                label="Unsuspend"
                disabled={busy}
                onClick={() => run(() => adminUnsuspendAccount(actorId))}
              />
            ) : restrictable ? (
              <ActionButton
                label="Suspend"
                disabled={busy}
                destructive
                onClick={() => ask('suspend')}
              />
            ) : null}

            {account.silenced ? (
              <ActionButton
                label="Unsilence"
                disabled={busy}
                onClick={() => run(() => adminUnsilenceAccount(actorId))}
              />
            ) : restrictable ? (
              <ActionButton
                label="Silence"
                disabled={busy}
                onClick={() => ask('silence')}
              />
            ) : null}

            {account.sensitized ? (
              <ActionButton
                label="Stop marking media as sensitive"
                disabled={busy}
                onClick={() => run(() => adminUnsensitiveAccount(actorId))}
              />
            ) : restrictable ? (
              <ActionButton
                label="Mark media as sensitive"
                disabled={busy}
                onClick={() => ask('sensitive')}
              />
            ) : null}

            {isLocal && account.disabled ? (
              <ActionButton
                label="Enable login"
                disabled={busy}
                onClick={() => run(() => adminEnableAccount(actorId))}
              />
            ) : null}
            {restrictable && isLocal && !account.disabled ? (
              <ActionButton
                label="Disable login"
                disabled={busy}
                destructive
                onClick={() => ask('disable')}
              />
            ) : null}

            {isLocal && !account.approved ? (
              <>
                <ActionButton
                  label="Approve"
                  disabled={busy}
                  onClick={() => run(() => adminApproveAccount(actorId))}
                />
                {restrictable ? (
                  <ActionButton
                    label="Reject"
                    disabled={busy}
                    destructive
                    onClick={() => ask('reject')}
                  />
                ) : null}
              </>
            ) : null}

            {restrictable && account.suspended ? (
              <ActionButton
                label="Delete permanently"
                disabled={busy}
                destructive
                onClick={() => ask('delete')}
              />
            ) : null}
          </div>
          {isOwnAccount ? (
            <p className="text-sm text-muted-foreground">
              This is your own account, so you can’t restrict, reject or delete
              it here.
            </p>
          ) : null}
        </div>
      )}
      {dialog}
    </div>
  )
}
