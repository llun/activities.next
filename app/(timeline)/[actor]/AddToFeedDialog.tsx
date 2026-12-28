'use client'

import { ListPlus, Loader2 } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { FC, RefObject, useCallback, useEffect, useId, useState } from 'react'

import {
  addListAccounts,
  getAccountLists,
  getLists,
  removeListAccounts
} from '@/lib/client'
import { Alert } from '@/lib/components/surface/Alert'
import { Button } from '@/lib/components/ui/button'
import { Checkbox } from '@/lib/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/lib/components/ui/dialog'
import { Label } from '@/lib/components/ui/label'
import type { ListEntity } from '@/lib/types/mastodon/list'

type FeedsState =
  | { status: 'loading' | 'error' }
  // `memberOf`: the feeds that hold the account, as last saved.
  | { status: 'loaded'; feeds: ListEntity[]; memberOf: string[] }

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The account's Mastodon id (`relationship.id`). */
  accountId: string
  actorName: string
  /** A feed takes only an account the viewer follows or has asked to follow. */
  followState: 'following' | 'requested' | 'none'
  onSaved: () => void
  returnFocusRef?: RefObject<HTMLElement | null>
}

// Picks which of the viewer's custom feeds hold an account. It opens on the
// feeds that hold it now, so it also takes the account out again.
export const AddToFeedDialog: FC<Props> = ({
  open,
  onOpenChange,
  accountId,
  actorName,
  followState,
  onSaved,
  returnFocusRef
}) => {
  const router = useRouter()
  const fieldId = useId()
  const canAdd = followState !== 'none'
  const [state, setState] = useState<FeedsState>({ status: 'loading' })
  const [picked, setPicked] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Raised by Try again; each opening reads the feeds anew too.
  const [attempt, setAttempt] = useState(0)

  // Reset while rendering the opening, so it never paints the last one's.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setState({ status: 'loading' })
      setError(null)
    }
  }

  useEffect(() => {
    if (!open || !canAdd) return
    let current = true
    Promise.all([getLists(), getAccountLists(accountId)])
      .then(([feeds, holding]) => {
        if (!current) return
        const memberOf = holding.map(({ id }) => id)
        setPicked(memberOf)
        setState({ status: 'loaded', feeds, memberOf })
      })
      .catch(() => {
        if (current) setState({ status: 'error' })
      })
    return () => {
      current = false
    }
  }, [open, canAdd, accountId, attempt])

  const onRetry = useCallback(() => {
    setState({ status: 'loading' })
    setAttempt((count) => count + 1)
  }, [])

  const feeds = state.status === 'loaded' ? state.feeds : []
  const changed =
    state.status === 'loaded'
      ? feeds.filter(
          ({ id }) => picked.includes(id) !== state.memberOf.includes(id)
        )
      : []

  const onSave = async () => {
    if (state.status !== 'loaded' || saving) return
    setSaving(true)
    setError(null)
    const results = await Promise.all(
      changed.map(async (feed) => {
        const adding = picked.includes(feed.id)
        const save = adding ? addListAccounts : removeListAccounts
        const saved = await save({
          listId: feed.id,
          accountIds: [accountId]
        }).catch(() => false)
        return { feed, adding, saved }
      })
    )
    setSaving(false)

    // What was saved stays saved: only the refused ones are left to try again.
    const saved = results.filter((result) => result.saved)
    if (saved.length > 0) {
      setState({
        ...state,
        memberOf: [
          ...state.memberOf.filter(
            (id) => !saved.some(({ feed }) => feed.id === id)
          ),
          ...saved.filter(({ adding }) => adding).map(({ feed }) => feed.id)
        ]
      })
      router.refresh()
    }
    const refused = results.filter((result) => !result.saved)
    if (refused.length > 0) {
      setError(
        `Could not change ${refused.map(({ feed }) => feed.title).join(', ')}. Please try again.`
      )
      return
    }
    onOpenChange(false)
    onSaved()
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!saving) onOpenChange(next)
      }}
    >
      <DialogContent
        onCloseAutoFocus={(event) => {
          const element = returnFocusRef?.current
          if (!element?.isConnected) return
          event.preventDefault()
          element.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>Add {actorName} to a custom feed</DialogTitle>
          <DialogDescription>
            {followState === 'none'
              ? `Follow ${actorName} first. A custom feed only takes accounts you follow.`
              : followState === 'requested'
                ? `Pick the feeds that show ${actorName}. Their posts appear once your follow request is accepted.`
                : `Pick the feeds that show ${actorName}. Only you can see your custom feeds.`}
          </DialogDescription>
        </DialogHeader>
        {!canAdd ? (
          <DialogFooter separated>
            <Button type="button" onClick={() => onOpenChange(false)}>
              Close
            </Button>
          </DialogFooter>
        ) : (
          <form
            className="flex min-w-0 flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault()
              void onSave()
            }}
          >
            {state.status === 'loading' ? (
              <p
                role="status"
                className="flex items-center gap-2 text-sm text-muted-foreground"
              >
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                Loading your custom feeds…
              </p>
            ) : state.status === 'error' ? (
              <Alert
                title="Couldn’t load your custom feeds"
                onRetry={onRetry}
              />
            ) : feeds.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                You have no custom feeds yet. Make one, then add {actorName} to
                it.
              </p>
            ) : (
              <fieldset disabled={saving} className="min-w-0">
                <legend className="sr-only">Your custom feeds</legend>
                <ul className="flex max-h-[40dvh] flex-col overflow-y-auto p-1">
                  {feeds.map((feed) => {
                    const id = `${fieldId}-${feed.id}`
                    const hintId = `${id}-hint`
                    return (
                      <li key={feed.id}>
                        <Label
                          htmlFor={id}
                          className="flex min-h-10 cursor-pointer items-center gap-3 py-2 font-normal"
                        >
                          <Checkbox
                            id={id}
                            checked={picked.includes(feed.id)}
                            onChange={(event) => {
                              const { checked } = event.target
                              setError(null)
                              setPicked((current) =>
                                checked
                                  ? [...current, feed.id]
                                  : current.filter((other) => other !== feed.id)
                              )
                            }}
                            aria-label={feed.title}
                            aria-describedby={
                              feed.exclusive ? hintId : undefined
                            }
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate">{feed.title}</span>
                            {feed.exclusive ? (
                              <span
                                id={hintId}
                                className="block text-xs text-muted-foreground"
                              >
                                Hides its members’ posts from Timeline
                              </span>
                            ) : null}
                          </span>
                        </Label>
                      </li>
                    )
                  })}
                </ul>
              </fieldset>
            )}
            {error ? <Alert title={error} /> : null}
            <DialogFooter separated>
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={saving}
              >
                Cancel
              </Button>
              {state.status === 'loaded' && feeds.length === 0 ? (
                <Button asChild>
                  <Link href="/feeds/new">
                    <ListPlus className="size-4" />
                    New custom feed
                  </Link>
                </Button>
              ) : (
                <Button type="submit" disabled={saving || changed.length === 0}>
                  {saving ? <Loader2 className="animate-spin" /> : null}
                  Save
                </Button>
              )}
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
