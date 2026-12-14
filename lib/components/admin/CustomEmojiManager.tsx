'use client'

import { Ban, Check, EyeOff, Trash2, Upload } from 'lucide-react'
import { ChangeEvent, FC, FormEvent, useEffect, useRef, useState } from 'react'

import {
  adminCreateCustomEmoji,
  adminDeleteCustomEmoji,
  adminUpdateCustomEmoji
} from '@/lib/client'
import { ADMIN_ICONS } from '@/lib/components/admin/adminIcons'
import { Alert } from '@/lib/components/surface/Alert'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { FormRow } from '@/lib/components/surface/FormRow'
import { Frame } from '@/lib/components/surface/Frame'
import { FramedList, FramedListItem } from '@/lib/components/surface/FramedList'
import { SaveBar } from '@/lib/components/surface/SaveBar'
import { Section } from '@/lib/components/surface/Section'
import { Badge } from '@/lib/components/ui/badge'
import { Button } from '@/lib/components/ui/button'
import { ConfirmDialog } from '@/lib/components/ui/confirm-dialog'
import { Input } from '@/lib/components/ui/input'
import { ACCEPTED_IMAGE_TYPES } from '@/lib/services/medias/constants'
import type { AdminCustomEmoji } from '@/lib/types/domain/customEmoji'
import { CUSTOM_EMOJI_SHORTCODE_REGEX } from '@/lib/types/domain/customEmoji'
import { cn } from '@/lib/utils'

interface Props {
  initialEmojis: AdminCustomEmoji[]
}

const sortByShortcode = (emojis: AdminCustomEmoji[]) =>
  [...emojis].sort((a, b) => a.shortcode.localeCompare(b.shortcode))

export const CustomEmojiManager: FC<Props> = ({ initialEmojis }) => {
  const [emojis, setEmojis] = useState<AdminCustomEmoji[]>(
    sortByShortcode(initialEmojis)
  )
  const [shortcode, setShortcode] = useState('')
  const [category, setCategory] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  // A 32px look at the chosen image beside the button, drawn on a canvas from
  // the decoded file, so no URL made from the user's file reaches the page.
  const previewRef = useRef<HTMLCanvasElement>(null)
  const [previewShown, setPreviewShown] = useState(false)
  useEffect(() => {
    setPreviewShown(false)
    if (!file || typeof createImageBitmap !== 'function') return
    let cancelled = false
    createImageBitmap(file).then(
      (bitmap) => {
        const canvas = previewRef.current
        const context = canvas?.getContext('2d')
        if (cancelled || !canvas || !context) {
          bitmap.close()
          return
        }
        // Contained and centred, as object-contain would.
        const scale = Math.min(
          canvas.width / bitmap.width,
          canvas.height / bitmap.height
        )
        const width = bitmap.width * scale
        const height = bitmap.height * scale
        context.clearRect(0, 0, canvas.width, canvas.height)
        context.drawImage(
          bitmap,
          (canvas.width - width) / 2,
          (canvas.height - height) / 2,
          width,
          height
        )
        bitmap.close()
        setPreviewShown(true)
      },
      // A file the browser cannot decode simply gets no preview.
      () => undefined
    )
    return () => {
      cancelled = true
    }
  }, [file])

  const onFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    setFile(event.target.files?.[0] ?? null)
  }

  const resetForm = () => {
    setShortcode('')
    setCategory('')
    setFile(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    setNotice(null)
    if (!file) {
      setError('Choose an image to upload.')
      return
    }
    if (!CUSTOM_EMOJI_SHORTCODE_REGEX.test(shortcode)) {
      setError('Shortcode may contain only letters, numbers, and underscores.')
      return
    }

    setSubmitting(true)
    try {
      const created = await adminCreateCustomEmoji({
        shortcode,
        image: file,
        category: category.trim() || undefined
      })
      setEmojis((current) => sortByShortcode([...current, created]))
      setNotice(`Added :${created.shortcode}:`)
      resetForm()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Upload failed')
    } finally {
      setSubmitting(false)
    }
  }

  const applyUpdate = async (
    id: string,
    patch: Parameters<typeof adminUpdateCustomEmoji>[0]
  ) => {
    setError(null)
    setNotice(null)
    try {
      const updated = await adminUpdateCustomEmoji(patch)
      setEmojis((current) =>
        sortByShortcode(
          current.map((emoji) => (emoji.id === id ? updated : emoji))
        )
      )
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Update failed')
    }
  }

  // The emoji the open "Delete" question is about; it stays set while the
  // dialog animates closed.
  const [deleting, setDeleting] = useState<AdminCustomEmoji | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)

  // Runs from the ConfirmDialog: a failure throws and shows inside it.
  const onDelete = async () => {
    if (!deleting) return
    setError(null)
    setNotice(null)
    await adminDeleteCustomEmoji(deleting.id)
    setEmojis((current) => current.filter((item) => item.id !== deleting.id))
    setDeleteOpen(false)
    setNotice(`Deleted :${deleting.shortcode}:`)
  }

  return (
    <div className="space-y-6">
      {error ? <Alert title={error} /> : null}
      {notice ? <Alert tone="success" title={notice} /> : null}
      <ConfirmDialog
        open={deleteOpen}
        title={`Delete :${deleting?.shortcode ?? ''}:?`}
        description="Posts that use it show the shortcode as text instead."
        confirmLabel="Delete emoji"
        destructive
        onCancel={() => setDeleteOpen(false)}
        onConfirm={onDelete}
      />

      {/* Upload form — mirrors the design system's "Add a sticker" section. */}
      <Section
        title="Add a custom emoji"
        description={
          <>
            Upload a PNG, JPEG, WebP, GIF or AVIF still and give it a shortcode.
            People type it between colons in a post, e.g.{' '}
            <span className="font-mono">:blobcheer:</span>.
          </>
        }
      >
        <form onSubmit={onSubmit}>
          <Frame
            form
            footer={
              <SaveBar
                variant="create"
                submit
                actionIcon={Upload}
                actionLabel={submitting ? 'Uploading…' : 'Upload emoji'}
                saving={submitting}
              />
            }
          >
            <FormRow
              label="Image"
              hint={file ? file.name : 'PNG, JPEG, WebP, GIF or AVIF'}
            >
              {({ describedBy }) => (
                <div className="flex items-center gap-3">
                  <Button
                    type="button"
                    variant="outline"
                    aria-describedby={describedBy}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload aria-hidden="true" />
                    Choose image
                  </Button>
                  {file ? (
                    // Drawn at twice its size for sharp screens.
                    <canvas
                      ref={previewRef}
                      width={64}
                      height={64}
                      role="img"
                      aria-label="Chosen image"
                      hidden={!previewShown}
                      className="size-8 shrink-0 rounded-md"
                    />
                  ) : null}
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept={ACCEPTED_IMAGE_TYPES.join(',')}
                    className="hidden"
                    onChange={onFileChange}
                  />
                </div>
              )}
            </FormRow>
            <FormRow
              label="Shortcode"
              htmlFor="emoji-shortcode"
              hint="Lowercase letters, numbers, and underscores. People type it as :shortcode:"
            >
              {({ describedBy }) => (
                <Input
                  id="emoji-shortcode"
                  value={shortcode}
                  onChange={(event) => setShortcode(event.target.value)}
                  placeholder="e.g. blobcheer"
                  autoComplete="off"
                  aria-describedby={describedBy}
                />
              )}
            </FormRow>
            <FormRow label="Category (optional)" htmlFor="emoji-category">
              <Input
                id="emoji-category"
                value={category}
                onChange={(event) => setCategory(event.target.value)}
                placeholder="e.g. cats"
                autoComplete="off"
              />
            </FormRow>
          </Frame>
        </form>
      </Section>

      {/* Existing emoji list — mirrors the design system's sticker list rows. */}
      <Section title="Custom emojis" meta={`${emojis.length} uploaded`}>
        {emojis.length === 0 ? (
          <EmptyState
            icon={ADMIN_ICONS.emojis}
            title="No custom emoji uploaded yet"
          >
            Emoji you upload above show up here.
          </EmptyState>
        ) : (
          <FramedList aria-label="Custom emojis">
            {emojis.map((emoji) => (
              <FramedListItem
                key={emoji.id}
                className={cn(
                  'flex flex-col gap-3 sm:flex-row sm:items-center',
                  emoji.disabled && 'opacity-60'
                )}
              >
                <img
                  src={emoji.static_url}
                  alt={`:${emoji.shortcode}:`}
                  className="size-10 shrink-0 object-contain"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    <span className="font-mono">:{emoji.shortcode}:</span>
                    {emoji.disabled ? (
                      <Badge tone="gray">Disabled</Badge>
                    ) : null}
                    {!emoji.visible_in_picker ? (
                      <Badge tone="gray">Hidden from picker</Badge>
                    ) : null}
                  </div>
                  <div className="mt-1">
                    <Input
                      aria-label={`Category for :${emoji.shortcode}:`}
                      defaultValue={emoji.category ?? ''}
                      placeholder="No category"
                      className="h-8 w-full max-w-56 text-xs"
                      onBlur={(event) => {
                        const next = event.target.value.trim() || null
                        if (next === (emoji.category ?? null)) return
                        applyUpdate(emoji.id, { id: emoji.id, category: next })
                      }}
                    />
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      applyUpdate(emoji.id, {
                        id: emoji.id,
                        visibleInPicker: !emoji.visible_in_picker
                      })
                    }
                  >
                    <EyeOff />
                    {emoji.visible_in_picker ? 'Hide' : 'Show'}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      applyUpdate(emoji.id, {
                        id: emoji.id,
                        disabled: !emoji.disabled
                      })
                    }
                  >
                    {emoji.disabled ? <Check /> : <Ban />}
                    {emoji.disabled ? 'Enable' : 'Disable'}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label={`Delete :${emoji.shortcode}:`}
                    className="border-destructive/40 text-destructive-text hover:bg-destructive/10 hover:text-destructive-text"
                    onClick={() => {
                      setDeleting(emoji)
                      setDeleteOpen(true)
                    }}
                  >
                    <Trash2 />
                    Delete
                  </Button>
                </div>
              </FramedListItem>
            ))}
          </FramedList>
        )}
      </Section>
    </div>
  )
}
