'use client'

import { Ban, Loader2 } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { FC, useState } from 'react'

import { unblock as unblockAccount } from '@/lib/client'
import { BlockDialog } from '@/lib/components/posts/actions/post-menu-dialogs'
import { Alert } from '@/lib/components/surface/Alert'
import { Button } from '@/lib/components/ui/button'
import type { Relationship as MastodonRelationship } from '@/lib/types/mastodon/account/relationship'

interface BlockActionProps {
  targetActorId: string
  isLoggedIn: boolean
  initialRelationship: MastodonRelationship | null
  /** Named in the dialog's title, as a post's menu names it. */
  actorName?: string
}

// Block on a profile: an outline button with red text (the only red in the
// row at rest), asking with the same dialog a post's menu uses.
export const BlockAction: FC<BlockActionProps> = ({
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
  const [isBlockDialogOpen, setIsBlockDialogOpen] = useState(false)
  const [error, setError] = useState('')

  if (!isLoggedIn || relationship === null) return null

  const onUnblock = async () => {
    setError('')
    setIsSubmitting(true)
    try {
      const nextRelationship = await unblockAccount({ targetActorId })
      if (!nextRelationship || nextRelationship.blocking) {
        setError('Failed to unblock account. Please try again.')
        return
      }

      setRelationship(nextRelationship)
      router.refresh()
    } catch (_err) {
      setError('Failed to unblock account. Please try again.')
    } finally {
      setIsSubmitting(false)
    }
  }

  if (relationship.blocking) {
    return (
      <div className="flex flex-col items-start gap-1">
        <Button
          type="button"
          variant="outline"
          onClick={onUnblock}
          disabled={isSubmitting}
        >
          {isSubmitting ? <Loader2 className="animate-spin" /> : <Ban />}
          Unblock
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
        className="text-destructive-text hover:text-destructive-text"
        onClick={() => setIsBlockDialogOpen(true)}
      >
        <Ban />
        Block
      </Button>
      <BlockDialog
        open={isBlockDialogOpen}
        onOpenChange={setIsBlockDialogOpen}
        actorName={actorName}
        targetActorId={targetActorId}
        onBlocked={setRelationship}
      />
    </>
  )
}
