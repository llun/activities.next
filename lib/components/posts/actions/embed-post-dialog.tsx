'use client'

import { Check, Copy } from 'lucide-react'
import { FC, useEffect, useId, useMemo, useState } from 'react'

import { Alert } from '@/lib/components/surface/Alert'
import { Button } from '@/lib/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/lib/components/ui/dialog'
import { Textarea } from '@/lib/components/ui/textarea'
import type { Status } from '@/lib/types/domain/status'
import { getHashFromStringSync } from '@/lib/utils/getHashFromStringClient'
import {
  buildStatusEmbedCode,
  buildStatusEmbedLinks
} from '@/lib/utils/statusEmbed'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  status: Status
}

/**
 * "Embed this post": the snippet a blog pastes to show the post as a card
 * (/embed/@user/<id>, framed by /embed.js), in a read-only box with a copy
 * button. The post menu offers it only for a local public or unlisted post.
 */
export const EmbedPostDialog: FC<Props> = ({ open, onOpenChange, status }) => {
  const codeId = useId()
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const code = useMemo(() => {
    const links = buildStatusEmbedLinks(status, getHashFromStringSync)
    return links ? buildStatusEmbedCode(links) : ''
  }, [status])

  useEffect(() => {
    if (open) {
      setCopied(false)
      setError(null)
    }
  }, [open])

  useEffect(() => {
    if (!copied) return
    const timeoutId = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timeoutId)
  }, [copied])

  const copyCode = async () => {
    setError(null)
    // navigator.clipboard is undefined in non-secure (HTTP) contexts.
    if (!navigator.clipboard) {
      setError('Copying requires a secure (HTTPS) connection.')
      return
    }
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
    } catch {
      setError("Couldn't copy the code. Please try again.")
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Embed this post</DialogTitle>
          <DialogDescription>
            Copy the code into a blog or website. The card links back to the
            post and keeps its like and repost counts up to date.
          </DialogDescription>
        </DialogHeader>
        <label htmlFor={codeId} className="sr-only">
          Embed code
        </label>
        <Textarea
          id={codeId}
          readOnly
          value={code}
          rows={6}
          spellCheck={false}
          onFocus={(event) => event.currentTarget.select()}
          className="max-h-48 resize-none rounded-none font-mono text-xs break-all md:text-xs"
        />
        {error ? <Alert title={error} /> : null}
        <DialogFooter separated>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            Close
          </Button>
          <Button
            type="button"
            onClick={() => void copyCode()}
            disabled={!code}
          >
            {copied ? (
              <Check aria-hidden="true" />
            ) : (
              <Copy aria-hidden="true" />
            )}
            {copied ? 'Copied' : 'Copy code'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
