'use client'

import { RotateCw, Trash2 } from 'lucide-react'
import { FC, useState } from 'react'

import {
  clearDiscardedJobs,
  dropAllDeadLetterJobs,
  retryAllDeadLetterJobs
} from '@/app/(timeline)/admin/queues/actions'
import { Button } from '@/lib/components/ui/button'
import { ConfirmDialog } from '@/lib/components/ui/confirm-dialog'

import { runQueueAction } from './queueActionResult'

interface Props {
  allCount?: number
  failedCount: number
  discardedCount: number
}

type Question = 'retry' | 'clear' | 'drop'

const plural = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? '' : 's'}`

export const AdminQueuesToolbar: FC<Props> = ({
  allCount = 0,
  failedCount,
  discardedCount
}) => {
  // The question stays set while the dialog animates closed.
  // So does the count it names, when the action's refreshed counts arrive.
  const [question, setQuestion] = useState<Question>('retry')
  const [askedCount, setAskedCount] = useState(0)
  const [open, setOpen] = useState(false)
  const ask = (next: Question) => {
    setQuestion(next)
    setAskedCount(
      { retry: failedCount, clear: discardedCount, drop: allCount }[next]
    )
    setOpen(true)
  }

  if (failedCount === 0 && discardedCount === 0 && allCount === 0) {
    return null
  }

  const questions = {
    retry: {
      title: `Retry ${plural(askedCount, 'failed job')}?`,
      description: 'Each job goes back on the queue and runs again.',
      confirmLabel: 'Retry all',
      destructive: false,
      action: retryAllDeadLetterJobs
    },
    clear: {
      title: `Delete ${plural(askedCount, 'discarded job')}?`,
      description: 'They are deleted for good and can’t be retried.',
      confirmLabel: 'Delete discarded jobs',
      destructive: true,
      action: clearDiscardedJobs
    },
    drop: {
      title: `Drop ${plural(askedCount, 'message')} in the dead letter queue?`,
      description: 'Every message is deleted for good and can’t be retried.',
      confirmLabel: 'Drop all messages',
      destructive: true,
      action: dropAllDeadLetterJobs
    }
  } satisfies Record<Question, unknown>
  const asked = questions[question]

  return (
    <div className="flex flex-wrap items-center gap-2">
      {failedCount > 0 && (
        <Button variant="outline" size="sm" onClick={() => ask('retry')}>
          <RotateCw />
          Retry all failed ({failedCount})
        </Button>
      )}
      {discardedCount > 0 && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => ask('clear')}
          className="text-destructive-text hover:bg-destructive/10 hover:text-destructive-text"
        >
          <Trash2 />
          Clear discarded ({discardedCount})
        </Button>
      )}
      {allCount > 0 && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => ask('drop')}
          className="text-destructive-text hover:bg-destructive/10 hover:text-destructive-text"
        >
          <Trash2 />
          Drop all messages ({allCount})
        </Button>
      )}
      <ConfirmDialog
        open={open}
        title={asked.title}
        description={asked.description}
        confirmLabel={asked.confirmLabel}
        destructive={asked.destructive}
        onCancel={() => setOpen(false)}
        onConfirm={async () => {
          await runQueueAction(asked.action)
          setOpen(false)
        }}
      />
    </div>
  )
}
