'use client'

import { Loader2, VolumeX } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { FC, useState } from 'react'

import { unmute as unmuteAccount } from '@/lib/client'
import { MuteDialog } from '@/lib/components/posts/actions/post-menu-dialogs'
import { Alert } from '@/lib/components/surface/Alert'
import { Button } from '@/lib/components/ui/button'
import type { Relationship as MastodonRelationship } from '@/lib/types/mastodon/account/relationship'

interface MuteActionProps {
  targetActorId: string
  isLoggedIn: boolean
  initialRelationship: MastodonRelationship | null
  /** Named in the dialog's title, as a post's menu names it. */
  actorName?: string
}

// Mute on a profile. It asks with the same dialog a post's menu uses, so
// muting reads the same wherever it starts.
export const MuteAction: FC<MuteActionProps> = ({
  targetActorId,
  isLoggedIn,
  initialRelationship,
  actorName = 'this account'
}) => {
  const router = useRouter()
  const [relationship, setRelationship] = useState<MastodonRelationship | null>(
    initialRelationship
  )
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isMuteDialogOpen, setIsMuteDialogOpen] = useState(false)
  const [error, setError] = useState('')

  if (!isLoggedIn || relationship === null) return null

  const onUnmute = async () => {
    setError('')
    setIsSubmitting(true)
    try {
      const next = await unmuteAccount({ targetActorId })
      if (!next || next.muting) {
        setError('Failed to unmute account. Please try again.')
        return
      }
      setRelationship(next)
      router.refresh()
    } catch (_err) {
      setError('Failed to unmute account. Please try again.')
    } finally {
      setIsSubmitting(false)
    }
  }

  if (relationship.muting) {
    return (
      <div className="flex flex-col items-start gap-1">
        <Button
          type="button"
          variant="outline"
          onClick={onUnmute}
          disabled={isSubmitting}
        >
          {isSubmitting ? <Loader2 className="animate-spin" /> : <VolumeX />}
          Unmute
        </Button>
        {error ? <Alert title={error} /> : null}
      </div>
    )
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        onClick={() => setIsMuteDialogOpen(true)}
      >
        <VolumeX />
        Mute
      </Button>
      <MuteDialog
        open={isMuteDialogOpen}
        onOpenChange={setIsMuteDialogOpen}
        actorName={actorName}
        targetActorId={targetActorId}
        onMuted={setRelationship}
      />
    </>
  )
}
