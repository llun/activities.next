'use client'

import { Check, X } from 'lucide-react'
import { useRef, useState } from 'react'

import {
  publishHostedBlueskySpacesKey,
  reviewHostedBlueskySpacesKey
} from '@/lib/client'
import { FormattedTime } from '@/lib/components/formatted-time'
import { Alert } from '@/lib/components/surface/Alert'
import { FormRow } from '@/lib/components/surface/FormRow'
import { SkeletonRows } from '@/lib/components/surface/Skeleton'
import { Badge } from '@/lib/components/ui/badge'
import { Button } from '@/lib/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@/lib/components/ui/dialog'
import { Input } from '@/lib/components/ui/input'
import type {
  HostedBlueskyAccountState,
  HostedBlueskySpacesKeyReview
} from '@/lib/utils/blueskyHosted'

const errorMessage = (error: unknown) =>
  error instanceof Error && error.message
    ? error.message
    : 'Something went wrong. Please try again.'

const CHECKS: {
  name: keyof HostedBlueskySpacesKeyReview['checks']
  // Left out where a pass says nothing the owner needs.
  passed?: string
  failed: string
  advice: string
}[] = [
  {
    name: 'canSign',
    passed: 'This server can sign changes to the account.',
    failed: 'This server can’t sign changes to the account.',
    advice: 'Its key was taken out of the identity record.'
  },
  {
    name: 'hostedHere',
    passed: 'The account still lives on this server.',
    failed: 'The identity record names another server or signing key.',
    advice: 'The account may have been moved away.'
  },
  {
    name: 'unchanged',
    passed: 'Nobody else changed it in the last 72 hours.',
    failed: 'Someone else changed it in the last 72 hours.',
    advice: 'Review it again 72 hours after that change.'
  },
  {
    name: 'noOtherKey',
    failed: 'The account already has another Spaces key.',
    advice: 'This server never replaces one it didn’t publish.'
  }
]

const CheckList = ({
  checks
}: Pick<HostedBlueskySpacesKeyReview, 'checks'>) => (
  <ul className="space-y-1">
    {CHECKS.map(({ name, passed, failed }) => {
      const text = checks[name] ? passed : failed
      if (!text) return null
      const Icon = checks[name] ? Check : X
      return (
        <li key={name} className="flex items-start gap-2">
          <Icon
            className={`mt-0.5 size-4 shrink-0 ${checks[name] ? 'text-success-text' : 'text-destructive-text'}`}
            aria-hidden="true"
          />
          <span>{text}</span>
        </li>
      )
    })}
  </ul>
)

interface Props {
  publishedAt: number | null
  disabled: boolean
  /** The key is published; the card takes the new state and says so. */
  onPublished: (state: HostedBlueskyAccountState) => void
}

/**
 * The hosted account card's Spaces key row: whether the key is in the
 * account's public identity record and, until it is, a dialog with the exact
 * change and the checks, published after the current password.
 */
export const HostedBlueskySpacesKey = ({
  publishedAt,
  disabled,
  onPublished
}: Props) => {
  const [open, setOpen] = useState(false)
  const [review, setReview] = useState<HostedBlueskySpacesKeyReview | null>(
    null
  )
  const [currentPassword, setCurrentPassword] = useState('')
  const [publishing, setPublishing] = useState(false)
  const [error, setError] = useState('')
  // The review the open dialog waits for: a late one of a closed dialog is
  // dropped.
  const reviewId = useRef(0)
  const publishedRef = useRef<HTMLDivElement>(null)

  const changeOpen = (next: boolean) => {
    // The operation can't be called back once it is sent, so its answer is
    // waited for.
    if (publishing) return
    setOpen(next)
    setCurrentPassword('')
    reviewId.current += 1
    // Closing leaves the review up while the dialog fades out.
    if (!next) return
    setReview(null)
    setError('')
    const id = reviewId.current
    reviewHostedBlueskySpacesKey()
      .then((result) => {
        if (id === reviewId.current) setReview(result)
      })
      .catch((caught: unknown) => {
        if (id === reviewId.current) setError(errorMessage(caught))
      })
  }

  const publish = async () => {
    if (!review || publishing) return
    setPublishing(true)
    setError('')
    try {
      const next = await publishHostedBlueskySpacesKey({
        reviewedPrev: review.prev,
        currentPassword
      })
      setOpen(false)
      setCurrentPassword('')
      onPublished(next)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setPublishing(false)
    }
  }

  const refused = review
    ? CHECKS.find(({ name }) => !review.checks[name])
    : undefined
  const finishing = review?.alreadyPublished === true && !refused
  // Nothing to publish: the review failed or one of its checks did.
  const blocked = refused !== undefined || (review === null && error !== '')

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <FormRow
        label="Spaces key"
        hint="Lets apps keep private data in this account."
      >
        {publishedAt !== null ? (
          <div
            ref={publishedRef}
            tabIndex={-1}
            className="flex min-w-0 flex-wrap items-center gap-2 text-sm outline-none"
          >
            <Badge tone="success">Published</Badge>
            <FormattedTime
              value={publishedAt}
              className="text-muted-foreground font-sans"
            />
          </div>
        ) : (
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
            <Badge>Not published</Badge>
            <DialogTrigger asChild>
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-auto px-0"
                aria-label="Review the Spaces key"
                disabled={disabled}
              >
                Review
              </Button>
            </DialogTrigger>
          </div>
        )}
      </FormRow>
      <DialogContent
        showCloseButton={false}
        className="max-h-[90dvh] overflow-y-auto motion-reduce:animate-none"
        onCloseAutoFocus={(event) => {
          // Published: the Review button is gone, so focus goes to its row.
          if (!publishedRef.current) return
          event.preventDefault()
          publishedRef.current.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {finishing
              ? 'Finish publishing the Spaces key?'
              : 'Publish the Spaces key?'}
          </DialogTitle>
          <DialogDescription>
            {finishing
              ? 'Your account’s public identity record already has this key. Nothing more is added to it.'
              : 'This adds one key to your account’s public identity record. The record keeps every change for good.'}
          </DialogDescription>
        </DialogHeader>
        <form
          id="hosted-bluesky-spaces-key-form"
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            void publish()
          }}
        >
          {review ? (
            <div className="space-y-3 text-sm">
              {refused ? null : (
                <div className="space-y-1">
                  <p className="font-medium">
                    {finishing ? 'What was added' : 'What will be added'}
                  </p>
                  <code className="block break-all font-mono text-xs">
                    atproto_kem: {review.key}
                  </code>
                  {finishing ? null : (
                    <p className="text-muted-foreground">
                      Nothing else changes: same handle, server and recovery
                      key.
                    </p>
                  )}
                </div>
              )}
              <CheckList checks={review.checks} />
            </div>
          ) : error ? null : (
            <SkeletonRows
              rows={6}
              rowClassName="h-5"
              className="space-y-2"
              label="Checking the account"
            />
          )}
          {blocked ? null : (
            <FormRow
              stacked
              className="p-0"
              label="Current password"
              htmlFor="hosted-bluesky-spaces-key-password"
            >
              <Input
                id="hosted-bluesky-spaces-key-password"
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
              />
            </FormRow>
          )}
          {refused ? (
            <Alert title="The key can’t be published now">
              {refused.advice}
            </Alert>
          ) : null}
          {error ? <Alert title={error} /> : null}
        </form>
        <DialogFooter separated>
          <Button
            type="button"
            variant="outline"
            disabled={publishing}
            onClick={() => changeOpen(false)}
          >
            {blocked ? 'Close' : 'Cancel'}
          </Button>
          {blocked ? null : (
            <Button
              type="submit"
              form="hosted-bluesky-spaces-key-form"
              disabled={review === null || publishing || currentPassword === ''}
            >
              {publishing
                ? 'Publishing…'
                : finishing
                  ? 'Finish'
                  : 'Publish key'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
