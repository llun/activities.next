'use client'

import { Check } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { FC, ReactNode, useEffect, useId, useState } from 'react'

import { hideGetStarted } from '@/lib/client'
import { getConnectionSnapshot } from '@/lib/client/connection'
import { Alert } from '@/lib/components/surface/Alert'
import { Frame } from '@/lib/components/surface/Frame'
import { FramedListItem } from '@/lib/components/surface/FramedList'
import { Button } from '@/lib/components/ui/button'
import { cn } from '@/lib/utils'

import type { GetStartedProgress } from './getStartedProgress'

export interface GetStartedProps {
  progress: GetStartedProgress
  /** The choice is saved: take the list away. */
  onHidden: () => void
}

// Back and Forward show the page as it was first fetched; a link fetches it
// again. Listens only while the list is away.
let hasReturned = false
const noteReturn = () => {
  hasReturned = window.location.pathname === '/'
}
// The router listens first, and React may draw the page inside its listener,
// before `noteReturn` runs: `window.event` tells. (On `window`, Chromium calls
// listeners in the order they were added, capture or not.)
const isReturning = () => hasReturned || window.event?.type === 'popstate'

// 44px on a touch screen.
const ACTION_CLASS = 'pointer-coarse:min-h-11'

const StepHint: FC<{ children: ReactNode }> = ({ children }) => (
  <p className="text-muted-foreground mt-0.5 break-words">{children}</p>
)

interface StepProps {
  title: string
  isDone: boolean
  /** What to do, gone once the step is done. */
  children: ReactNode
  /** What to expect once it is done. */
  doneHint?: string
}

const Step: FC<StepProps> = ({ title, isDone, children, doneHint }) => (
  <FramedListItem className="flex items-start gap-3">
    <span
      aria-hidden="true"
      className={cn(
        'bg-background flex size-5 shrink-0 items-center justify-center rounded-sm border',
        isDone ? 'border-primary' : 'border-input'
      )}
    >
      {isDone ? (
        <Check className="text-primary-text size-3.5" strokeWidth={3} />
      ) : null}
    </span>
    <div className="min-w-0 text-sm">
      <h3 className={cn('font-semibold', isDone && 'text-muted-foreground')}>
        {title}
        {isDone ? (
          <>
            {' '}
            <span className="sr-only">(done)</span>
          </>
        ) : null}
      </h3>
      {!isDone ? children : doneHint ? <StepHint>{doneHint}</StepHint> : null}
    </div>
  </FramedListItem>
)

/**
 * A new member's first steps, above their own first posts and in place of the
 * empty Timeline's panel. The server says which are done; Hide puts the list
 * away for good for this profile (`getStartedHidden` in its settings).
 * MainPageTimeline keeps it mounted while the feed below refreshes.
 */
export const GetStarted: FC<GetStartedProps> = ({ progress, onHidden }) => {
  const router = useRouter()
  const headingId = useId()
  const [isHiding, setIsHiding] = useState(false)
  const [hasFailed, setHasFailed] = useState(false)

  // Following someone or saving the profile and then pressing Back would show
  // the steps as they were, so a return asks the server again. Not while
  // offline: a refresh that fails reloads the whole page, and the composer.
  useEffect(() => {
    window.removeEventListener('popstate', noteReturn)
    if (isReturning() && getConnectionSnapshot().state === 'online') {
      router.refresh()
    }
    hasReturned = false
    return () => window.addEventListener('popstate', noteReturn)
  }, [router])

  const handleHide = async () => {
    if (isHiding) return
    setIsHiding(true)
    setHasFailed(false)
    const isSaved = await hideGetStarted().catch(() => false)
    setIsHiding(false)
    if (isSaved) onHidden()
    else setHasFailed(true)
  }

  return (
    <div className="space-y-3">
      {hasFailed ? (
        <Alert title="Couldn't hide this list">Try again in a moment.</Alert>
      ) : null}
      <section aria-labelledby={headingId}>
        <Frame muted>
          <div className="flex items-center justify-between gap-3 border-b py-2 pr-2 pl-4">
            <h2 id={headingId} className="text-base font-semibold">
              Get started
            </h2>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={cn(ACTION_CLASS, 'text-muted-foreground')}
              aria-disabled={isHiding}
              onClick={handleHide}
            >
              Hide <span className="sr-only">this list</span>
            </Button>
          </div>
          <ul className="divide-y">
            {progress.isEmailConfirmed !== undefined ? (
              <Step
                title="Confirm your email"
                isDone={progress.isEmailConfirmed}
              >
                <StepHint>Open the link we sent you.</StepHint>
              </Step>
            ) : null}
            <Step
              title="Follow a few people"
              isDone={progress.isFollowing}
              doneHint="Their new posts show up here."
            >
              <StepHint>
                <Link
                  href="/search?type=accounts"
                  className="text-primary-text underline underline-offset-4"
                >
                  Search
                </Link>{' '}
                for a name or an address such as @mira@social.example.
              </StepHint>
              <Button
                asChild
                variant="outline"
                size="sm"
                className={cn(ACTION_CLASS, 'mt-3')}
              >
                <Link href="/explore?tab=people">Find people</Link>
              </Button>
            </Step>
            <Step
              title="Add a photo and a few words about you"
              isDone={progress.hasProfile}
            >
              <StepHint>People see these before they follow you.</StepHint>
              <Button
                asChild
                variant="outline"
                size="sm"
                className={cn(ACTION_CLASS, 'mt-3')}
              >
                <Link href="/settings/profile">Edit profile</Link>
              </Button>
            </Step>
            <Step title="Write your first post" isDone={progress.hasPosted}>
              <StepHint>Say hello, or share a photo or an activity.</StepHint>
            </Step>
          </ul>
        </Frame>
      </section>
    </div>
  )
}
