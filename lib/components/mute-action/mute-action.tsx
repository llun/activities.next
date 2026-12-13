'use client'

import { Loader2, VolumeX } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { FC, useEffect, useRef, useState } from 'react'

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
  /**
   * Where a refusal goes. Without it the reason is an Alert under the button;
   * a profile passes it to show one Alert under its whole action row.
   */
  onError?: (message: string | null) => void
}

// Mute on a profile. It asks with the same dialog a post's menu uses, so
// muting reads the same wherever it starts.
export const MuteAction: FC<MuteActionProps> = ({
  targetActorId,
  isLoggedIn,
  initialRelationship,
  actorName = 'this account',
  onError
}) => {
  const router = useRouter()
  const [relationship, setRelationship] = useState<MastodonRelationship | null>(
    initialRelationship
  )
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isMuteDialogOpen, setIsMuteDialogOpen] = useState(false)
  // Mute and Unmute swap buttons: focus moves to the new one, never to the
  // page.
  const buttonRef = useRef<HTMLButtonElement>(null)
  const refocusRef = useRef(false)
  useEffect(() => {
    if (!refocusRef.current) return
    refocusRef.current = false
    buttonRef.current?.focus()
  }, [relationship])
  const [error, setErrorText] = useState('')
  const setError = (message: string) => {
    if (onError) onError(message || null)
    else setErrorText(message)
  }

  if (!isLoggedIn || relationship === null) return null

  const onUnmute = async () => {
    if (isSubmitting) return
    setError('')
    setIsSubmitting(true)
    try {
      const next = await unmuteAccount({ targetActorId })
      if (!next || next.muting) {
        setError('Failed to unmute account. Please try again.')
        return
      }
      refocusRef.current = true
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
          ref={buttonRef}
          onClick={onUnmute}
          aria-disabled={isSubmitting || undefined}
          aria-busy={isSubmitting || undefined}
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
        ref={buttonRef}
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
        onMuted={(next) => {
          refocusRef.current = true
          setRelationship(next)
        }}
        returnFocusRef={buttonRef}
      />
    </>
  )
}
