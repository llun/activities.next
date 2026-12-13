'use client'

import { AlertTriangle } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useState } from 'react'

import { deleteActor } from '@/lib/client'
import { Alert } from '@/lib/components/surface/Alert'
import { FormRow } from '@/lib/components/surface/FormRow'
import { Button } from '@/lib/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/lib/components/ui/dialog'
import { Label } from '@/lib/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/lib/components/ui/radio-group'

interface DeleteActorDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  actorId: string
  actorUsername: string
  actorDomain: string
}

export function DeleteActorDialog({
  open,
  onOpenChange,
  actorId,
  actorUsername,
  actorDomain
}: DeleteActorDialogProps) {
  const router = useRouter()
  const [delayOption, setDelayOption] = useState<'immediate' | 'delayed'>(
    'delayed'
  )
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleDelete = async () => {
    setError(null)
    setIsLoading(true)

    try {
      await deleteActor({
        actorId,
        delayDays: delayOption === 'delayed' ? 3 : 0
      })

      onOpenChange(false)
      router.refresh()
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'An error occurred while deleting the profile'
      )
    } finally {
      setIsLoading(false)
    }
  }

  const handleOpenChange = (newOpen: boolean) => {
    if (!newOpen) {
      setDelayOption('delayed')
      setError(null)
    }
    onOpenChange(newOpen)
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-destructive-text">
            <AlertTriangle className="h-5 w-5" />
            Delete profile
          </DialogTitle>
          <DialogDescription>
            You are about to delete{' '}
            <strong>
              @{actorUsername}@{actorDomain}
            </strong>
            . This action cannot be undone.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <Alert
            live={false}
            title="Warning: All data will be permanently deleted"
          >
            <ul className="mt-1 list-inside list-disc">
              <li>All posts and media</li>
              <li>All followers and following relationships</li>
              <li>All likes and notifications</li>
              <li>Profile information</li>
            </ul>
          </Alert>

          <FormRow
            stacked
            className="p-0"
            label="When should this profile be deleted?"
          >
            {({ labelledBy }) => (
              <RadioGroup
                aria-labelledby={labelledBy}
                value={delayOption}
                onValueChange={(value) =>
                  setDelayOption(value as 'immediate' | 'delayed')
                }
                className="space-y-2"
              >
                <div className="flex items-start gap-3 py-1">
                  <RadioGroupItem
                    value="delayed"
                    id="delayed"
                    className="mt-1"
                  />
                  <div className="space-y-1">
                    <Label htmlFor="delayed" className="font-medium">
                      Delete after 3 days (recommended)
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      You can cancel the deletion within 3 days if you change
                      your mind. The profile will be disabled immediately.
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-3 py-1">
                  <RadioGroupItem
                    value="immediate"
                    id="immediate"
                    className="mt-1"
                  />
                  <div className="space-y-1">
                    <Label htmlFor="immediate" className="font-medium">
                      Delete immediately
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      The profile and all data will be deleted right away. This
                      cannot be undone.
                    </p>
                  </div>
                </div>
              </RadioGroup>
            )}
          </FormRow>

          {error && <Alert title={error} />}
        </div>

        <DialogFooter separated>
          <Button
            type="button"
            variant="outline"
            onClick={() => handleOpenChange(false)}
            disabled={isLoading}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            onClick={handleDelete}
            disabled={isLoading}
          >
            {isLoading
              ? 'Deleting…'
              : delayOption === 'delayed'
                ? 'Schedule deletion'
                : 'Delete now'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
