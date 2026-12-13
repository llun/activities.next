'use client'

import { Flag } from 'lucide-react'
import { FC, useRef, useState } from 'react'

import { ReportDialog } from '@/lib/components/posts/actions/report-dialog'
import { Button } from '@/lib/components/ui/button'

interface ReportActionProps {
  targetActorId: string
  isLoggedIn: boolean
  /** Named in the dialog's title. */
  actorName?: string
  /** The account's own server, when it is on another one: offers a copy. */
  forwardDomain?: string
  /** Called once the report is sent, for the row to confirm it. */
  onReported?: () => void
}

// Report on a profile: the report dialog a post's menu uses, about the
// account rather than one post.
export const ReportAction: FC<ReportActionProps> = ({
  targetActorId,
  isLoggedIn,
  actorName,
  forwardDomain,
  onReported
}) => {
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)

  if (!isLoggedIn) return null

  return (
    <>
      <Button
        ref={buttonRef}
        type="button"
        variant="outline"
        onClick={() => setOpen(true)}
      >
        <Flag />
        Report
      </Button>
      <ReportDialog
        open={open}
        onOpenChange={setOpen}
        targetActorId={targetActorId}
        actorName={actorName}
        forwardDomain={forwardDomain}
        onReported={onReported}
        returnFocusRef={buttonRef}
      />
    </>
  )
}
