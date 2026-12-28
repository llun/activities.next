'use client'

import { FC } from 'react'

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/lib/components/ui/dialog'

const SHORTCUTS = [
  { key: 'n', label: 'Write a new post' },
  { key: 'j', label: 'Go to the next post or notification' },
  { key: 'k', label: 'Go to the previous post or notification' },
  { key: 'Enter', label: 'Open the one you are on' },
  { key: '?', label: 'Show this list' }
]

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** The list of keyboard shortcuts `?` opens. */
export const ShortcutsDialog: FC<Props> = ({ open, onOpenChange }) => (
  <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Keyboard shortcuts</DialogTitle>
        <DialogDescription>
          They are off while you are typing or a dialog is open.
        </DialogDescription>
      </DialogHeader>
      <dl className="divide-y divide-border text-sm">
        {SHORTCUTS.map(({ key, label }) => (
          <div
            key={key}
            className="flex flex-row-reverse items-center justify-between gap-4 py-2"
          >
            <dt>
              <kbd className="inline-flex min-w-7 items-center justify-center rounded-ctl border bg-muted px-1.5 py-0.5 font-mono text-xs">
                {key}
              </kbd>
            </dt>
            <dd>{label}</dd>
          </div>
        ))}
      </dl>
    </DialogContent>
  </Dialog>
)
