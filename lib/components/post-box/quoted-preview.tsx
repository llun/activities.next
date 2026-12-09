import { X } from 'lucide-react'
import { FC } from 'react'

import { ActorInfo } from '@/lib/components/posts/actor'
import { Button } from '@/lib/components/ui/button'
import type { Status } from '@/lib/types/domain/status'
import { cn } from '@/lib/utils'
import { cleanClassName } from '@/lib/utils/text/cleanClassName'
import { getActualStatus } from '@/lib/utils/text/getActualStatus'
import { getSafeSanitizedHtml } from '@/lib/utils/text/getSafeSanitizedHtml'

interface Props {
  host: string
  status?: Status
  onClose?: () => void
  disabled?: boolean
  className?: string
}

// Composer preview of the status being quoted, mirroring ReplyPreview. Pinned
// under the textarea so the author sees what they're quoting before posting.
export const QuotedPreview: FC<Props> = ({
  status,
  onClose,
  disabled,
  className
}) => {
  if (!status) return null

  const actualStatus = getActualStatus(status)
  const previewText = getSafeSanitizedHtml(
    actualStatus.sanitizedHtml,
    actualStatus.text
  )
  const parsedPreview = previewText ? cleanClassName(previewText) : null

  return (
    <section
      className={cn(
        'overflow-hidden rounded-xl border border-border/60 border-l-4 border-l-primary/40 bg-muted/20 px-3 py-2',
        className
      )}
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            <span className="shrink-0 font-medium">Quoting</span>
            <div className="min-w-0 flex-1 text-sm text-foreground">
              <ActorInfo actor={status.actor} actorId={status.actorId || ''} />
            </div>
          </div>
          <div className="mt-1 text-sm text-muted-foreground leading-relaxed line-clamp-2 break-words [&_a]:text-(color:--link-color) [&_a]:underline [&_a]:underline-offset-2 [&_a:hover]:text-(color:--link-color-hover) [&_p]:inline [&_p]:after:content-['_'] [&_br]:hidden">
            {parsedPreview ?? (
              <span className="italic">No content preview</span>
            )}
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={() => onClose?.()}
          disabled={disabled}
          aria-label="Dismiss quote"
          className="shrink-0 text-muted-foreground hover:text-foreground"
        >
          <X className="size-4" />
        </Button>
      </div>
    </section>
  )
}
