'use client'

import { Trash2, UserRound } from 'lucide-react'
import Link from 'next/link'
import { useState } from 'react'

import { Alert } from '@/lib/components/surface/Alert'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { Button } from '@/lib/components/ui/button'

import { DeleteActorDialog } from './DeleteActorDialog'

interface DeleteActorSectionProps {
  actorId: string
  actorUsername: string
  actorDomain: string
  isDefaultActor: boolean
  isOnlyActor: boolean
  deletionStatus: string | null
}

/**
 * The body of Settings › Delete this profile: the irreversible action is an
 * error-tone alert card whose action is the destructive button; when the actor
 * cannot be deleted, or is already going, it says so without offering the
 * button.
 */
export function DeleteActorSection({
  actorId,
  actorUsername,
  actorDomain,
  isDefaultActor,
  isOnlyActor,
  deletionStatus
}: DeleteActorSectionProps) {
  const [isDialogOpen, setIsDialogOpen] = useState(false)

  // The only profile, or the default one, can't go: say why and where to fix
  // it rather than offering the button. "Only" wins, since with one profile
  // there is no other to make the default.
  if (isOnlyActor || isDefaultActor) {
    return (
      <EmptyState
        icon={UserRound}
        title={
          isOnlyActor
            ? 'This is your only profile'
            : 'This is your default profile'
        }
        action={
          <Button asChild variant="outline" size="sm">
            <Link href="/account/profiles">
              {isOnlyActor ? 'Add a profile' : 'Choose another default'}
            </Link>
          </Button>
        }
      >
        {isOnlyActor
          ? 'An account keeps at least one profile, so this one can’t be deleted. Add another profile and make it the default, then delete this one here.'
          : 'You sign in as this profile, so it can’t be deleted. Make another profile the default in Account › Profiles first.'}
      </EmptyState>
    )
  }

  // If already being deleted, show status
  if (deletionStatus) {
    return (
      <Alert tone="warning" title="Deletion in progress" live={false}>
        {deletionStatus === 'deleting'
          ? 'This profile is being deleted…'
          : 'This profile is scheduled for deletion.'}
      </Alert>
    )
  }

  return (
    <>
      <Alert
        title="Delete this profile"
        live={false}
        action={
          <Button
            variant="destructive"
            size="sm"
            onClick={() => setIsDialogOpen(true)}
          >
            <Trash2 className="h-4 w-4 mr-2" />
            Delete profile
          </Button>
        }
      >
        Permanently delete this profile and all associated data.
      </Alert>

      <DeleteActorDialog
        open={isDialogOpen}
        onOpenChange={setIsDialogOpen}
        actorId={actorId}
        actorUsername={actorUsername}
        actorDomain={actorDomain}
      />
    </>
  )
}
