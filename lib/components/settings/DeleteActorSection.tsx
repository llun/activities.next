'use client'

import { Trash2 } from 'lucide-react'
import { useState } from 'react'

import { Alert } from '@/lib/components/surface/Alert'
import { Frame } from '@/lib/components/surface/Frame'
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

  // Don't show delete button if this is the default or only actor
  if (isDefaultActor || isOnlyActor) {
    return (
      <Frame>
        <p className="text-muted-foreground px-4 py-4 text-sm">
          {isDefaultActor
            ? 'This is your default profile and cannot be deleted. Set another profile as default first.'
            : 'This is your only profile and cannot be deleted.'}
        </p>
      </Frame>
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
