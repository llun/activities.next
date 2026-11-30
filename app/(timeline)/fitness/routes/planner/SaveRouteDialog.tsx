'use client'

import { FC, FormEvent, useEffect, useState } from 'react'

import { Alert } from '@/lib/components/surface/Alert'
import { FormRow } from '@/lib/components/surface/FormRow'
import { Button } from '@/lib/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/lib/components/ui/dialog'
import { Input } from '@/lib/components/ui/input'
import { Textarea } from '@/lib/components/ui/textarea'

export const ROUTE_NAME_MAX_LENGTH = 255
export const ROUTE_DESCRIPTION_MAX_LENGTH = 2000

interface Props {
  open: boolean
  initialName: string
  initialDescription: string
  /** A failed save's message, shown above the buttons. */
  error: string | null
  onOpenChange: (open: boolean) => void
  /** Saves the route; the dialog stays open until it settles. */
  onSave: (values: {
    name: string
    description: string | null
  }) => Promise<void>
}

export const SaveRouteDialog: FC<Props> = ({
  open,
  initialName,
  initialDescription,
  error,
  onOpenChange,
  onSave
}) => {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [isSaving, setIsSaving] = useState(false)

  // Seeded on open, so a cancelled edit never leaks into the next one.
  useEffect(() => {
    if (!open) return
    setName(initialName)
    setDescription(initialDescription)
  }, [open, initialName, initialDescription])

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (!name.trim()) return
    setIsSaving(true)
    try {
      await onSave({
        name: name.trim(),
        description: description.trim() || null
      })
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !isSaving && onOpenChange(next)}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Save route</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <FormRow
            stacked
            className="p-0"
            label="Route name"
            htmlFor="route-name"
          >
            <Input
              id="route-name"
              required
              maxLength={ROUTE_NAME_MAX_LENGTH}
              value={name}
              onChange={(event) => setName(event.target.value)}
              disabled={isSaving}
            />
          </FormRow>
          <FormRow
            stacked
            className="p-0"
            label="Description"
            htmlFor="route-description"
            hint="Optional."
          >
            {({ describedBy }) => (
              <Textarea
                id="route-description"
                maxLength={ROUTE_DESCRIPTION_MAX_LENGTH}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                disabled={isSaving}
                aria-describedby={describedBy}
              />
            )}
          </FormRow>

          {error && <Alert title={error} />}

          <DialogFooter separated>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isSaving}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={isSaving || !name.trim()}>
              {isSaving ? 'Saving…' : 'Save route'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
