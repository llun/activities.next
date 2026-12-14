'use client'

import {
  ChevronDown,
  Download,
  ExternalLink,
  FilePlus,
  GitCompareArrows,
  Watch
} from 'lucide-react'
import Link from 'next/link'
import { ChangeEvent, FC, Ref } from 'react'

import type { StatusFitnessFileItem } from '@/lib/client'
import { BrandedDeviceLink } from '@/lib/components/posts/BrandedDeviceLink'
import { Button } from '@/lib/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/lib/components/ui/dropdown-menu'
import { ACCEPTED_FITNESS_FILE_EXTENSIONS } from '@/lib/services/fitness-files/constants'
import { cn } from '@/lib/utils'
import {
  formatFitnessDistance,
  formatFitnessDuration
} from '@/lib/utils/fitness'
import {
  getDeviceDisplayLabel,
  getDeviceLinkTarget
} from '@/lib/utils/fitnessDeviceBrands'

type RecordingFile = Pick<
  StatusFitnessFileItem,
  'deviceGearName' | 'deviceName' | 'deviceManufacturer' | 'fileName'
>

/**
 * The device a recording was made on, or null when nothing names one. The gear
 * row's name overrides the recorded one, so this is non-null whenever EITHER is
 * present — a device renamed to something the brand map cannot resolve would
 * otherwise vanish from the page.
 */
export const getRecordingDeviceLabel = (
  file: Pick<
    RecordingFile,
    'deviceGearName' | 'deviceName' | 'deviceManufacturer'
  >
): string | null =>
  file.deviceGearName?.trim() ||
  getDeviceDisplayLabel(file.deviceName, file.deviceManufacturer)

/**
 * What a recording is called wherever several are listed: its device, else its
 * file name. A status can hold files with no device information at all (a GPX
 * export has none), and a row with no name would be unpickable.
 */
export const getRecordingLabel = (file: RecordingFile): string =>
  getRecordingDeviceLabel(file) || file.fileName

// `<distance> · <elapsed time> · <TYPE>`, each part skipped when the file has
// no value for it. Elapsed rather than moving time: the rows tell recordings of
// one ride apart, and a watch and a head unit disagree most on what they called
// a stop.
const getRecordingSummary = (file: StatusFitnessFileItem): string =>
  [
    formatFitnessDistance(file.totalDistanceMeters ?? undefined),
    formatFitnessDuration(file.totalDurationSeconds ?? undefined),
    file.fileType.toUpperCase()
  ]
    .filter(Boolean)
    .join(' · ')

// 30px beside the 30px picker trigger, 40px under a coarse pointer (the touch
// band every small control gets, see `buttonVariants`).
const OUTLINE_SQUARE_BUTTON =
  'inline-flex size-[30px] pointer-coarse:size-10 shrink-0 items-center justify-center rounded-sm border border-input bg-card text-muted-foreground shadow-[inset_0_-2px_0_var(--control-edge)] transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 dark:border-input dark:bg-input-surface/30 dark:hover:bg-input-surface/50'

/**
 * The selected recording's download. `href` is set only for the owner:
 * `GET /api/v1/fitness-files/:id` serves the original upload, which still holds
 * the ends a privacy location trims off the map and the route data, so it is
 * owner-only and a link shown to anyone else would only 404.
 */
const DownloadRecordingButton: FC<{
  href: string
  fileType: string
  /** Visible text for the line that has nothing else to say. */
  label?: string
}> = ({ href, fileType, label }) => {
  const name = `Download ${fileType.toUpperCase()} file`
  return (
    <a
      href={href}
      title={name}
      aria-label={label ? undefined : name}
      className={cn(
        OUTLINE_SQUARE_BUTTON,
        label &&
          'w-auto gap-1.5 px-2.5 text-sm font-medium pointer-coarse:w-auto'
      )}
    >
      <Download className="size-3.5" aria-hidden="true" />
      {label ? (
        <>
          <span>{label}</span>
          <span className="sr-only"> ({name.toLowerCase()})</span>
        </>
      ) : null}
    </a>
  )
}

/**
 * Opens the Compare page of this activity's recordings, the one on screen
 * first, so the owner can line the devices up stream by stream.
 */
const CompareRecordingsLink: FC<{ href: string }> = ({ href }) => {
  return (
    <Link
      href={href}
      prefetch={false}
      title="Compare recordings"
      aria-label="Compare recordings"
      className={OUTLINE_SQUARE_BUTTON}
    >
      <GitCompareArrows className="size-3.5" aria-hidden="true" />
    </Link>
  )
}

/** The owner's "Add recording": a button and the file input it opens. */
export interface AddRecordingControl {
  inputRef: Ref<HTMLInputElement>
  buttonRef: Ref<HTMLButtonElement>
  /** A file is being added; the button waits for it. */
  busy: boolean
  onChoose: () => void
  onFileChange: (event: ChangeEvent<HTMLInputElement>) => void
}

/**
 * Opens the file picker for another recording of this activity. Beside the
 * download, where the owner's other recording controls are; the server decides
 * whether the file matches. It says what it does in words: an icon alone did
 * not tell a reader it adds a second device's file to this activity.
 */
const AddRecordingButton: FC<{ control: AddRecordingControl }> = ({
  control
}) => (
  <>
    <button
      ref={control.buttonRef}
      type="button"
      disabled={control.busy}
      onClick={control.onChoose}
      className={cn(
        OUTLINE_SQUARE_BUTTON,
        'w-auto gap-1.5 px-2.5 text-sm font-medium pointer-coarse:w-auto',
        'disabled:pointer-events-none disabled:opacity-50'
      )}
    >
      <FilePlus className="size-3.5" aria-hidden="true" />
      <span>Add recording</span>
    </button>
    <input
      ref={control.inputRef}
      type="file"
      data-add-recording
      accept={ACCEPTED_FITNESS_FILE_EXTENSIONS.join(',')}
      className="hidden"
      tabIndex={-1}
      aria-hidden="true"
      onChange={control.onFileChange}
    />
  </>
)

const PRIMARY_PILL =
  'shrink-0 rounded-sm border px-1.5 py-px font-mono text-[10px] font-medium uppercase tracking-wide tabular-nums text-muted-foreground'

/**
 * The selected recording's device page (the owner) or its manufacturer (a
 * visitor): what `BrandedDeviceLink` linked to before the picker replaced it,
 * decided by the same `getDeviceLinkTarget`. Nothing when that would be plain
 * text, so no separator is drawn either.
 */
const DeviceLinkItem: FC<{
  selected: StatusFitnessFileItem
  isOwner: boolean
}> = ({ selected, isOwner }) => {
  const target = getDeviceLinkTarget({
    deviceName: selected.deviceName,
    deviceManufacturer: selected.deviceManufacturer,
    deviceGearId: selected.deviceGearId,
    deviceGearName: selected.deviceGearName,
    isOwner
  })
  if (!target) return null

  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem asChild className="rounded-lg px-3 py-2 text-sm">
        {target.kind === 'owner' ? (
          <Link
            // Same reason as `BrandedDeviceLink`: no prefetch on a feed-weight
            // link.
            prefetch={false}
            href={target.href}
            aria-label={`Device page for ${target.label}`}
          >
            <Watch className="size-4" aria-hidden="true" />
            Device page
          </Link>
        ) : (
          <a href={target.href} target="_blank" rel="noopener noreferrer">
            <ExternalLink className="size-4" aria-hidden="true" />
            {target.brandName} website
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        )}
      </DropdownMenuItem>
    </>
  )
}

const RecordingPicker: FC<{
  files: StatusFitnessFileItem[]
  selected: StatusFitnessFileItem
  isOwner: boolean
  /** The trigger, so focus can come back to it when the alert it follows goes. */
  triggerRef?: Ref<HTMLButtonElement>
  onSelect: (fileId: string) => void
  /** Owner only: the "Make primary" action on each other recording. */
  onMakePrimary?: (fileId: string) => void
  /**
   * The recording being made primary, which disables the action everywhere. The
   * activity card says so in one place, so the row itself keeps its label.
   */
  makingPrimaryId: string | null
}> = ({
  files,
  selected,
  isOwner,
  triggerRef,
  onSelect,
  onMakePrimary,
  makingPrimaryId
}) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button
        ref={triggerRef}
        variant="outline"
        // The visible text is only the device, which says nothing about what the
        // button does. "Recorded with" is the text just before it, so it is not
        // repeated in the name.
        aria-label={`${getRecordingLabel(selected)}, choose recording`}
        // `shrink` over the button's own `shrink-0`: next to the download
        // button the trigger is what gives, truncating its label, so the two
        // stay on one line on a phone.
        className="h-[30px] min-w-0 max-w-[min(100%,18rem)] shrink gap-1.5 px-2.5 text-sm font-medium pointer-coarse:h-10"
      >
        <Watch className="size-3.5 text-primary" aria-hidden="true" />
        <span className="truncate">{getRecordingLabel(selected)}</span>
        {/* Muted: the chevron is chrome, not content. */}
        <ChevronDown
          className="size-3.5 text-muted-foreground"
          aria-hidden="true"
        />
      </Button>
    </DropdownMenuTrigger>
    {/* Chrome shared with `SectionNavSelect` (the orange wash on the
        current one) — the two menus sit within a screen of each other on this
        page and a mismatch reads as a mistake. */}
    <DropdownMenuContent
      align="start"
      sideOffset={6}
      // Keeps the menu off the screen edge on a phone instead of flush to it.
      collisionPadding={16}
      className="w-80 max-w-[calc(100vw-2rem)]"
    >
      <DropdownMenuLabel className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        Recordings
      </DropdownMenuLabel>
      {files.map((file) => {
        const isCurrent = file.id === selected.id
        const label = getRecordingLabel(file)
        const summary = getRecordingSummary(file)
        return (
          // `role="none"` wrapper: two sibling menu items, so the row and its
          // action are both reached with the arrow keys. A bare `<button>` in a
          // Radix menu is not — the menu swallows Tab — and nesting one inside
          // the row's item would be a button in a button.
          <div
            key={file.id}
            role="none"
            className={cn(
              'flex items-center gap-1 rounded-lg',
              isCurrent && 'bg-primary/10'
            )}
          >
            <DropdownMenuItem
              onSelect={() => onSelect(file.id)}
              // State-driven menu (nothing navigates), so the boolean form
              // rather than aria-current="page".
              aria-current={isCurrent ? 'true' : undefined}
              className={cn(
                'flex min-w-0 flex-1 items-start gap-2.5 rounded-lg px-3 py-2',
                isCurrent && [
                  'text-primary-text focus:bg-primary/10 focus:text-primary-text dark:focus:bg-primary/10',
                  // "Held on focus" would otherwise make the focused current
                  // row identical to its resting state; the ring keeps focus
                  // visible there (WCAG 2.4.7).
                  'focus:ring-2 focus:ring-primary/50'
                ]
              )}
            >
              <Watch
                className={cn(
                  'mt-0.5 size-4',
                  isCurrent ? 'text-primary' : 'text-popover-foreground'
                )}
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="truncate font-medium">{label}</span>
                  {file.isPrimary ? (
                    <span className={PRIMARY_PILL}>Primary</span>
                  ) : null}
                </span>
                {summary ? (
                  <span className="block text-xs text-muted-foreground">
                    {summary}
                  </span>
                ) : null}
              </span>
            </DropdownMenuItem>
            {/* Only a finished recording: the server refuses one still being
                processed (or failed), and an action that can only fail is
                better not offered. */}
            {onMakePrimary &&
            !file.isPrimary &&
            file.processingStatus === 'completed' ? (
              <DropdownMenuItem
                disabled={makingPrimaryId !== null}
                onSelect={() => onMakePrimary(file.id)}
                aria-label={`Make primary: ${label}`}
                className="mr-2 shrink-0 rounded-md border px-2 py-1 text-xs font-medium"
              >
                Make primary
              </DropdownMenuItem>
            ) : null}
          </div>
        )
      })}
      <DeviceLinkItem selected={selected} isOwner={isOwner} />
    </DropdownMenuContent>
  </DropdownMenu>
)

/**
 * The "Recorded with" line of the activity card.
 *
 * - Several recordings of the activity: the device is a picker over all of them
 *   (it replaces the separate "Activity file" card), because which recording the
 *   page describes is what a device name already says.
 * - One recording: today's plain "Recorded with <device>" line.
 * - The owner also gets the selected recording's download beside it. With no
 *   device to name, that button is the whole line (labelled "Original file"),
 *   so an owner can still reach a file the card says nothing about; everyone
 *   else sees nothing.
 */
export const RecordingLine: FC<{
  files: StatusFitnessFileItem[]
  selected: StatusFitnessFileItem | undefined
  isOwner: boolean
  /** Set for the owner only; see `DownloadRecordingButton`. */
  downloadHref?: string
  /** The picker's trigger (several recordings only). */
  triggerRef?: Ref<HTMLButtonElement>
  onSelect: (fileId: string) => void
  onMakePrimary?: (fileId: string) => void
  makingPrimaryId: string | null
  /** Set for the owner only; see `AddRecordingButton`. */
  addRecording?: AddRecordingControl
  /** Set for the owner only, when two recordings are processed. */
  compareHref?: string | null
}> = ({
  files,
  selected,
  isOwner,
  downloadHref,
  triggerRef,
  onSelect,
  onMakePrimary,
  makingPrimaryId,
  addRecording,
  compareHref
}) => {
  if (!selected) return null

  const isPicker = files.length > 1
  const deviceLabel = getRecordingDeviceLabel(selected)
  const download = downloadHref ? (
    <DownloadRecordingButton
      href={downloadHref}
      fileType={selected.fileType}
      label={isPicker || deviceLabel ? undefined : 'Original file'}
    />
  ) : null

  const add =
    isOwner && addRecording ? (
      <AddRecordingButton control={addRecording} />
    ) : null

  if (!isPicker && !deviceLabel && !download && !add) return null

  if (isPicker) {
    return (
      // Only the words may wrap: the picker and the download button stay one
      // unit on one line, the picker truncating when the row is narrow.
      <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-muted-foreground">
        <span>Recorded with</span>
        <div className="flex min-w-0 max-w-full items-center gap-2">
          <RecordingPicker
            files={files}
            selected={selected}
            isOwner={isOwner}
            triggerRef={triggerRef}
            onSelect={onSelect}
            onMakePrimary={isOwner ? onMakePrimary : undefined}
            makingPrimaryId={makingPrimaryId}
          />
          {isOwner && compareHref ? (
            <CompareRecordingsLink href={compareHref} />
          ) : null}
          {download}
        </div>
        {/* Its own item, with words: it wraps under the picker on a phone
            rather than squeezing the device name. */}
        {add}
      </div>
    )
  }

  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
      {deviceLabel ? (
        <div className="text-sm text-muted-foreground">
          Recorded with{' '}
          <BrandedDeviceLink
            deviceName={selected.deviceName}
            deviceManufacturer={selected.deviceManufacturer}
            deviceGearId={selected.deviceGearId}
            deviceGearName={selected.deviceGearName}
            isOwner={isOwner}
          />
        </div>
      ) : null}
      {download || add ? (
        <div className="flex items-center gap-2">
          {download}
          {add}
        </div>
      ) : null}
    </div>
  )
}
