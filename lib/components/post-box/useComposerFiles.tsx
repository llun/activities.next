import { ImagePlus } from 'lucide-react'
import { ClipboardEvent, DragEvent, FC, useRef, useState } from 'react'

const lines = (text: string) => text.split(/[\r\n]+/).filter(Boolean)

/**
 * The files a paste is about, or none when it is a paste of text. Text wins:
 * spreadsheet cells and words from a page come with a picture of themselves.
 * Files copied in a file manager come with their own names as the text, which
 * is not text to paste.
 */
export const getPastedFiles = ({
  files,
  getData
}: {
  files: Iterable<File>
  getData: (type: string) => string
}): File[] => {
  const pasted = Array.from(files)
  const names = pasted.map((file) => file.name)
  const isText = lines(getData('text/plain')).some(
    (line) => !names.includes(line.split('/').pop() ?? line)
  )
  if (isText) return []
  return pasted.map((file, index) =>
    // Browsers call every copied picture "image.png", and the composer takes a
    // file name only once.
    /^image\.\w+$/.test(file.name)
      ? new File([file], file.name.replace('.', `-${Date.now() + index}.`), {
          type: file.type
        })
      : file
  )
}

/**
 * Pasting files into, and dropping them on, a composer's form. Spread
 * `fileHandlers` on the form. While `enabled` is false a drop is refused (the
 * pointer says so) rather than left to the browser, which would leave the page
 * and the post for the file. A drag of anything but files is left alone.
 */
export const useComposerFiles = ({
  enabled,
  onFiles
}: {
  enabled: boolean
  onFiles: (files: File[]) => void
}) => {
  const [isDragging, setIsDragging] = useState(false)
  // A drag enters each element under the pointer before it leaves the last.
  const depthRef = useRef(0)
  const setDepth = (depth: number) => {
    depthRef.current = Math.max(0, depth)
    setIsDragging(depthRef.current > 0)
  }
  const forFiles =
    (handle: (event: DragEvent<HTMLElement>) => void) =>
    (event: DragEvent<HTMLElement>) => {
      if (event.dataTransfer.types.includes('Files')) handle(event)
    }

  return {
    isDragging: isDragging && enabled,
    fileHandlers: {
      onPaste: (event: ClipboardEvent<HTMLElement>) => {
        const { clipboardData } = event
        const files = getPastedFiles({
          files: clipboardData.files,
          getData: (type) => clipboardData.getData(type)
        })
        if (files.length === 0) return
        event.preventDefault()
        onFiles(files)
      },
      onDragEnter: forFiles(() => setDepth(depthRef.current + 1)),
      onDragLeave: forFiles(() => setDepth(depthRef.current - 1)),
      onDragOver: forFiles((event) => {
        event.preventDefault()
        event.dataTransfer.dropEffect = enabled ? 'copy' : 'none'
      }),
      onDrop: forFiles((event) => {
        event.preventDefault()
        setDepth(0)
        if (enabled) onFiles(Array.from(event.dataTransfer.files))
      })
    }
  }
}

/** Covers the (positioned) composer while files are held over it. */
export const ComposerDropOverlay: FC<{ show: boolean; label: string }> = ({
  show,
  label
}) =>
  show ? (
    <div
      aria-hidden="true"
      data-testid="composer-drop"
      className="pointer-events-none absolute -inset-2 z-20 flex items-center justify-center gap-2 border-2 border-dashed border-primary bg-card/90 text-sm font-semibold"
    >
      <ImagePlus className="size-5 text-primary" />
      {label}
    </div>
  ) : null
