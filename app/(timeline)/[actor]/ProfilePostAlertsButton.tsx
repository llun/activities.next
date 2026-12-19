'use client'

import { Bell, BellRing, Loader2 } from 'lucide-react'
import { FC, useState } from 'react'

import { updateFollowPreferences } from '@/lib/client'
import { Button } from '@/lib/components/ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from '@/lib/components/ui/tooltip'
import type { Relationship as MastodonRelationship } from '@/lib/types/mastodon/account/relationship'
import { cn } from '@/lib/utils'

interface Props {
  targetActorId: string
  /** The profile's name, in the button's accessible name. */
  targetName: string
  /** Whether post alerts are on (`relationship.notifying`). */
  notifying: boolean
  onChange: (relationship: MastodonRelationship) => void
  onError: (message: string | null) => void
}

const ON_TOOLTIP = 'You get a notification for each new post'

// Post alerts on a profile you follow: a bell toggle beside Following, primary
// while on. It sets `notify` on the follow through the follow endpoint, as
// Mastodon's bell does; each new post then makes a `status` notification.
export const ProfilePostAlertsButton: FC<Props> = ({
  targetActorId,
  targetName,
  notifying,
  onChange,
  onError
}) => {
  const [saving, setSaving] = useState(false)

  const onToggle = async () => {
    if (saving) return
    setSaving(true)
    onError(null)
    try {
      const next = await updateFollowPreferences({
        targetActorId,
        notify: !notifying
      })
      onChange(next)
    } catch {
      onError(
        notifying
          ? 'Could not turn off post alerts. Please try again.'
          : 'Could not turn on post alerts. Please try again.'
      )
    } finally {
      setSaving(false)
    }
  }

  const label = notifying
    ? `Stop notifying me when ${targetName} posts`
    : `Notify me when ${targetName} posts`
  const Icon = saving ? Loader2 : notifying ? BellRing : Bell

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={label}
          aria-pressed={notifying}
          aria-busy={saving || undefined}
          onClick={() => void onToggle()}
          className={cn(
            'shrink-0',
            notifying &&
              'border-primary-edge bg-primary/10 text-primary-text hover:bg-primary/15 hover:text-primary-text'
          )}
        >
          <Icon aria-hidden="true" className={cn(saving && 'animate-spin')} />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{notifying ? ON_TOOLTIP : label}</TooltipContent>
    </Tooltip>
  )
}
