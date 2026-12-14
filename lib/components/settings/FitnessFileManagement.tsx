'use client'

import {
  Copy,
  Download,
  FileUp,
  Files,
  Gauge,
  HardDrive,
  MoreHorizontal,
  RefreshCw,
  Trash2
} from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { FC, ReactNode, useEffect, useRef, useState } from 'react'

import { useViewerTimeZone } from '@/app/(timeline)/fitness/useViewerTimeZone'
import {
  deleteFitnessFile,
  retryAllFitnessImports,
  retryFitnessImportBatch,
  retryFitnessProcessing
} from '@/lib/client'
import {
  FileListPagination,
  ItemsPerPageDropdown,
  getFileStatusLink
} from '@/lib/components/settings/fileManagementShared'
import { Alert } from '@/lib/components/surface/Alert'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { Section } from '@/lib/components/surface/Section'
import { StatCell } from '@/lib/components/surface/StatCell'
import { StatStrip } from '@/lib/components/surface/StatStrip'
import { Badge } from '@/lib/components/ui/badge'
import { Button } from '@/lib/components/ui/button'
import { ConfirmDialog } from '@/lib/components/ui/confirm-dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/lib/components/ui/dropdown-menu'
import { Progress } from '@/lib/components/ui/progress'
import { formatInteger } from '@/lib/fitness/calendar/format'
import type {
  UnfinishedFileState,
  UnfinishedRetryTarget
} from '@/lib/services/fitness-files/unfinishedState'
import { cn } from '@/lib/utils'
import { formatDateTime } from '@/lib/utils/formatDate'
import { formatFileSize } from '@/lib/utils/formatFileSize'

export interface FitnessFileItem {
  id: string
  actorId: string
  fileName: string
  fileType: 'fit' | 'gpx' | 'tcx' | 'zip'
  mimeType: string
  bytes: number
  description?: string
  createdAt: number
  url: string
  statusId?: string
  importStatus?: 'pending' | 'completed' | 'failed'
  importError?: string | null
  // Why this file's route map is missing. Separate from importError: the
  // activity itself imported fine. This page is the owner's own file list, so
  // it is the one surface that shows the reason rather than just the fact.
  mapError?: string | null
  // Whether a map exists despite `mapError` — a failed REgeneration keeps the
  // previous one, so the copy must not claim there is none.
  hasMapData?: boolean
  // A non-primary file (the second device of a merged same-ride post) never
  // owns the status's map, so a reason left on one is not actionable: the retry
  // the post offers deliberately skips it.
  isPrimary?: boolean
  importBatchId?: string
}

/** A file not counted yet, listed in "Not processed". */
export interface UnfinishedFitnessFileItem extends FitnessFileItem {
  state: UnfinishedFileState
  /** What Retry runs; none while it still runs or for a refused recording. */
  retry: UnfinishedRetryTarget | null
  /** When its import or processing last moved (epoch milliseconds). */
  since: number
}

interface Props {
  used: number
  limit: number
  /** The page of finished files. */
  fitnessFiles: FitnessFileItem[]
  /**
   * The newest files not counted yet (importing, processing, failed, stopped
   * or refused), listed above Storage instead of in the dated list.
   */
  unfinishedFiles?: UnfinishedFitnessFileItem[]
  /** How many files are not counted yet, when more than the ones listed. */
  unfinishedTotal?: number
  // Computed server-side across ALL the actor's files (failed import / failed
  // processing / stuck processing), so the "Retry all failed" button stays
  // visible even when the retriable files are on another page. Defaults to a
  // fail-safe `false` (button hidden) when not provided.
  hasRetriableImport?: boolean
  currentPage: number
  itemsPerPage: number
  /** How many finished files there are: the list's heading and pages. */
  totalItems: number
  /** The import section, rendered between the storage strip and the list. */
  children?: ReactNode
}

/**
 * When the file was uploaded, in the viewer's own zone. The zone is unknown on
 * the server and during hydration, so those renders use UTC and the first
 * client render switches; `toLocaleString()` in render used to give the
 * server's zone and the browser's a different string, a hydration mismatch.
 */
const FileUploadedAt: FC<{ createdAt: number; timeZone: string }> = ({
  createdAt,
  timeZone
}) => {
  return (
    <time
      dateTime={new Date(createdAt).toISOString()}
      className="font-mono tabular-nums"
    >
      {formatDateTime(createdAt, { timeZone })}
    </time>
  )
}

const EMPTY_UNFINISHED: UnfinishedFitnessFileItem[] = []

const retryKey = (target: UnfinishedRetryTarget) =>
  target.kind === 'batch'
    ? `batch:${target.batchId}`
    : `status:${target.statusId}`

// With the day: a file stranded since last week must not read like today.
const formatSince = (time: number, timeZone: string) =>
  formatDateTime(time, { timeZone })

/** The badge and the line under the facts that say why a file is not counted. */
const describeUnfinished = (
  file: UnfinishedFitnessFileItem,
  timeZone: string
): { badge: ReactNode; note: ReactNode; destructive?: boolean } => {
  const importFailed = file.importStatus === 'failed'
  switch (file.state) {
    case 'refused':
      return {
        badge: <Badge tone="gray">Not added</Badge>,
        note: file.importError
      }
    case 'failed':
      return {
        badge: (
          <Badge tone="destructive">
            {importFailed ? 'Import failed' : 'Processing failed'}
          </Badge>
        ),
        // Processing writes its own error to importError too.
        note:
          file.importError ||
          `Couldn’t ${importFailed ? 'import' : 'process'} this activity file. Your original file is safe.`,
        destructive: true
      }
    case 'stuck':
      return {
        badge: <Badge tone="warning">Processing stopped</Badge>,
        note: 'It stopped before it finished. Retry to run it again.'
      }
    case 'processing':
      return {
        badge: <Badge tone="info">Processing</Badge>,
        note: (
          <>
            Processing since{' '}
            <time dateTime={new Date(file.since).toISOString()}>
              {formatSince(file.since, timeZone)}
            </time>
            . It usually takes under a minute.
          </>
        )
      }
  }
}

/**
 * One file. On a wide screen one line: the name, its type, size, upload date
 * and post link, then the row's own action (Retry) and its ⋯ menu (Download,
 * Copy ID, Delete). On a phone the name and the menu share the first line and
 * the facts take the second. Notes (why it is not counted, a route-map
 * failure) and a description follow on lines of their own. The raw id is not
 * printed: the maintenance scripts take it, so "Copy ID" puts it on the
 * clipboard.
 */
const FileRow: FC<{
  file: FitnessFileItem
  timeZone: string
  badges?: ReactNode
  notes?: ReactNode
  actions?: ReactNode
  /** The row's "ID copied" mark, while it shows. */
  idCopied?: boolean
  /** The clipboard refused: the row shows the id to select by hand. */
  copyFailed?: boolean
  onCopyId: () => void
  onDelete: (trigger: HTMLElement | null) => void
}> = ({
  file,
  timeZone,
  badges,
  notes,
  actions,
  idCopied = false,
  copyFailed = false,
  onCopyId,
  onDelete
}) => {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const postLink = file.statusId
    ? getFileStatusLink(file.actorId, file.statusId)
    : null
  return (
    <li data-testid="fitness-file-row" className="space-y-1 px-4 py-2.5">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1 sm:flex sm:items-center sm:gap-3">
          <p
            className="truncate text-sm font-medium sm:min-w-0 sm:flex-1"
            title={file.fileName}
          >
            {file.fileName}
          </p>
          <div className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono tabular-nums sm:mt-0 sm:shrink-0 sm:flex-nowrap">
            <Badge tone="gray" className="uppercase">
              {file.fileType}
            </Badge>
            {badges}
            <span>{formatFileSize(file.bytes)}</span>
            <span aria-hidden="true">·</span>
            <FileUploadedAt createdAt={file.createdAt} timeZone={timeZone} />
            {postLink ? (
              <>
                <span aria-hidden="true">·</span>
                <Link
                  href={postLink}
                  prefetch={false}
                  className="text-primary-text font-sans hover:underline"
                >
                  View post
                </Link>
              </>
            ) : null}
            {idCopied ? (
              <span aria-hidden="true" className="font-sans">
                · ID copied
              </span>
            ) : null}
          </div>
        </div>
        {actions}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              ref={triggerRef}
              variant="ghost"
              size="icon-sm"
              aria-label={`Actions for ${file.fileName}`}
              className="shrink-0"
            >
              <MoreHorizontal aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem asChild>
              <a href={file.url} download>
                <Download aria-hidden="true" />
                Download
              </a>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onCopyId}>
              <Copy aria-hidden="true" />
              Copy ID
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onSelect={() => onDelete(triggerRef.current)}
            >
              <Trash2 aria-hidden="true" />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {copyFailed ? (
        // Beside the row the copy was asked for, not only in the list's
        // status line, which may be scrolled out of view.
        <p className="text-muted-foreground text-xs break-all">
          Couldn’t copy. ID:{' '}
          <span className="text-foreground font-mono select-all">
            {file.id}
          </span>
        </p>
      ) : null}
      {notes}
      {file.description ? (
        <div className="text-sm">{file.description}</div>
      ) : null}
    </li>
  )
}

/** Which list a Copy ID came from, so its message shows under that list. */
type CopySection = 'unfinished' | 'processed'

export function FitnessFileManagement({
  used,
  limit,
  fitnessFiles: initialFitnessFiles,
  unfinishedFiles: initialUnfinishedFiles = EMPTY_UNFINISHED,
  unfinishedTotal = initialUnfinishedFiles.length,
  hasRetriableImport = false,
  currentPage,
  itemsPerPage,
  totalItems,
  children
}: Props) {
  const router = useRouter()
  const [fitnessFiles, setFitnessFiles] = useState(initialFitnessFiles)
  const [unfinishedFiles, setUnfinishedFiles] = useState(initialUnfinishedFiles)
  const [currentUsed, setCurrentUsed] = useState(used)
  // Counted down on a delete like `currentUsed`, so the strip and the
  // headings do not keep counting a file that is gone.
  const [finishedCount, setFinishedCount] = useState(totalItems)
  const [unfinishedCount, setUnfinishedCount] = useState(unfinishedTotal)
  // Read once here rather than per row; see `FileUploadedAt`.
  const timeZone = useViewerTimeZone() ?? 'UTC'
  const [fileToDelete, setFileToDelete] = useState<FitnessFileItem | null>(null)
  // The row's ⋯ trigger: the menu item that opened the dialog is gone when it
  // closes, so focus goes back to the row's menu button.
  const deleteReturnFocusRef = useRef<HTMLElement | null>(null)
  // One live region for Copy ID, mounted from the start so its change is
  // announced; the row shows its own short mark.
  // `at` restarts the short-lived mark when the same file is copied again.
  const [copied, setCopied] = useState<{ id: string; at: number } | null>(null)
  const [copyFailedId, setCopyFailedId] = useState<string | null>(null)
  const copiedId = copied?.id ?? null
  const [copyMessage, setCopyMessage] = useState<{
    section: CopySection
    text: string
  } | null>(null)
  const [retryingKey, setRetryingKey] = useState<string | null>(null)
  const [queuedKeys, setQueuedKeys] = useState<Set<string>>(new Set())
  const [retryError, setRetryError] = useState<string | null>(null)
  const [retryingAll, setRetryingAll] = useState(false)

  useEffect(() => {
    setFitnessFiles(initialFitnessFiles)
    setUnfinishedFiles(initialUnfinishedFiles)
    setCurrentUsed(used)
    setFinishedCount(totalItems)
    setUnfinishedCount(unfinishedTotal)
    // Drop the "retry queued" flag for any file that still needs a retry in
    // the refreshed data, so its Retry button reappears instead of being stuck
    // on "Retry queued" forever when a retry did not clear the failure.
    setQueuedKeys((prev) => {
      if (prev.size === 0) return prev
      const stillFailingKeys = new Set(
        initialUnfinishedFiles.flatMap((file) =>
          file.retry ? [retryKey(file.retry)] : []
        )
      )
      const next = new Set(
        [...prev].filter((key) => !stillFailingKeys.has(key))
      )
      return next.size === prev.size ? prev : next
    })
  }, [
    initialFitnessFiles,
    initialUnfinishedFiles,
    used,
    totalItems,
    unfinishedTotal
  ])

  const handleDeleteClick = (
    fitnessFile: FitnessFileItem,
    trigger: HTMLElement | null
  ) => {
    deleteReturnFocusRef.current = trigger
    setFileToDelete(fitnessFile)
  }

  // `ConfirmDialog` keeps itself open while this runs and shows a thrown
  // error's message in its Alert.
  const handleDeleteConfirm = async () => {
    if (!fileToDelete) return

    try {
      await deleteFitnessFile(fileToDelete.id)
    } catch (error) {
      throw new Error(
        error instanceof Error && error.message
          ? error.message
          : 'Failed to delete fitness file. Please check your connection and try again.',
        { cause: error }
      )
    }

    const wasUnfinished = unfinishedFiles.some(
      (file) => file.id === fileToDelete.id
    )
    if (wasUnfinished) {
      setUnfinishedFiles((prev) =>
        prev.filter((file) => file.id !== fileToDelete.id)
      )
      setUnfinishedCount((prev) => Math.max(0, prev - 1))
    } else {
      setFitnessFiles((prev) =>
        prev.filter((file) => file.id !== fileToDelete.id)
      )
      setFinishedCount((prev) => Math.max(0, prev - 1))
    }
    setCurrentUsed((prev) => Math.max(0, prev - fileToDelete.bytes))
    // The row and its menu button are gone: focus goes to the menu button
    // of the row after it (or before it, for the last row), which stays
    // mounted, so a keyboard user carries on in the list.
    const row = deleteReturnFocusRef.current?.closest('li') ?? null
    const neighbour = (row?.nextElementSibling ??
      row?.previousElementSibling ??
      null) as HTMLElement | null
    deleteReturnFocusRef.current =
      neighbour?.querySelector<HTMLElement>(
        'button[aria-label^="Actions for"]'
      ) ?? null
    setFileToDelete(null)
  }

  const handleCopyId = async (
    fitnessFile: FitnessFileItem,
    section: CopySection
  ) => {
    try {
      await navigator.clipboard.writeText(fitnessFile.id)
      setCopyFailedId(null)
      setCopied({ id: fitnessFile.id, at: Date.now() })
      setCopyMessage({
        section,
        text: `Copied the ID of ${fitnessFile.fileName}.`
      })
    } catch {
      // No clipboard (an insecure origin, a denied permission): show the id
      // so it can still be selected by hand, and keep it shown.
      setCopied(null)
      setCopyFailedId(fitnessFile.id)
      setCopyMessage({
        section,
        text: `Couldn’t copy. The ID of ${fitnessFile.fileName} is ${fitnessFile.id}.`
      })
    }
  }

  // "Copied" is short-lived like the row's own "ID copied" mark, which also
  // lets the next copy be announced again.
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => {
      setCopied(null)
      setCopyMessage(null)
    }, 2000)
    return () => window.clearTimeout(timer)
  }, [copied])

  const copyStatus = (section: CopySection) => (
    <p
      role="status"
      className="text-muted-foreground text-xs break-all empty:hidden"
    >
      {copyMessage?.section === section ? copyMessage.text : null}
    </p>
  )

  const handleRetry = async (target: UnfinishedRetryTarget) => {
    if (retryingKey) return

    const key = retryKey(target)
    setRetryingKey(key)
    setRetryError(null)
    try {
      if (target.kind === 'batch') {
        // Visibility is only consulted for manual-upload batches
        // (Strava-activity retries use the account's configured default
        // visibility from fitness settings). The original choice is not
        // stored on the file, so retry with the safe, non-publicizing
        // `private` rather than risk re-publishing an originally
        // unlisted/private post as public.
        await retryFitnessImportBatch(target.batchId, 'private')
      } else {
        // Processing failed or stopped after the post was made: the post's
        // own retry runs it again, as its Retry on the activity page does.
        await retryFitnessProcessing(target.statusId)
      }
      // It runs asynchronously on the queue, so refresh to pick up the new
      // status.
      setQueuedKeys((prev) => new Set(prev).add(key))
      router.refresh()
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to retry. Please try again.'
      setRetryError(message)
    } finally {
      setRetryingKey(null)
    }
  }

  const handleRetryAllFailed = async () => {
    if (retryingAll) return

    setRetryingAll(true)
    setRetryError(null)
    try {
      // Requeues every failed/stuck fitness import for the actor in one call so
      // a burst of failed Strava activities doesn't need a per-post retry. The
      // imports run asynchronously on the queue, so refresh to pick up the new
      // statuses.
      await retryAllFitnessImports()
      router.refresh()
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to retry imports. Please try again.'
      setRetryError(message)
    } finally {
      setRetryingAll(false)
    }
  }

  const percentUsed = limit > 0 ? Math.min((currentUsed / limit) * 100, 100) : 0

  const handleItemsPerPageChange = (value: number) => {
    router.push(`/fitness/files?limit=${value}&page=1`)
  }

  const goToPage = (page: number) => {
    router.push(`/fitness/files?limit=${itemsPerPage}&page=${page}`)
  }

  const retryErrorAlert = retryError ? (
    <Alert title="We couldn’t retry">{retryError}</Alert>
  ) : null

  return (
    <div className="space-y-6">
      {unfinishedFiles.length > 0 ? (
        <Section
          title="Not processed"
          meta={`${formatInteger(unfinishedCount)} ${unfinishedCount === 1 ? 'file' : 'files'}`}
          actions={
            hasRetriableImport ? (
              <Button
                variant="outline"
                size="sm"
                onClick={handleRetryAllFailed}
                disabled={retryingAll}
              >
                <RefreshCw aria-hidden="true" />
                {retryingAll ? 'Retrying…' : 'Retry all failed'}
              </Button>
            ) : null
          }
        >
          {retryErrorAlert}
          {copyStatus('unfinished')}
          <ul className="divide-y rounded-lg border">
            {unfinishedFiles.map((fitnessFile) => {
              const { badge, note, destructive } = describeUnfinished(
                fitnessFile,
                timeZone
              )
              const target = fitnessFile.retry
              const key = target ? retryKey(target) : null
              const retryQueued = Boolean(key && queuedKeys.has(key))
              return (
                <FileRow
                  key={fitnessFile.id}
                  file={fitnessFile}
                  timeZone={timeZone}
                  badges={badge}
                  notes={
                    <div className="space-y-0.5 text-xs">
                      {note ? (
                        <p
                          className={cn(
                            'break-words',
                            destructive
                              ? 'text-destructive-text'
                              : 'text-muted-foreground'
                          )}
                        >
                          {note}
                        </p>
                      ) : null}
                      {retryQueued ? (
                        <p className="text-muted-foreground">
                          Retry queued — refresh to see the result.
                        </p>
                      ) : null}
                    </div>
                  }
                  actions={
                    target && !retryQueued ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleRetry(target)}
                        disabled={retryingKey !== null}
                        // Which file, for a screen reader moving between rows.
                        aria-label={`${retryingKey === key ? 'Retrying' : 'Retry'} ${fitnessFile.fileName}`}
                      >
                        <RefreshCw aria-hidden="true" />
                        {retryingKey === key ? 'Retrying…' : 'Retry'}
                      </Button>
                    ) : null
                  }
                  idCopied={copiedId === fitnessFile.id}
                  copyFailed={copyFailedId === fitnessFile.id}
                  onCopyId={() => void handleCopyId(fitnessFile, 'unfinished')}
                  onDelete={(trigger) =>
                    handleDeleteClick(fitnessFile, trigger)
                  }
                />
              )
            })}
          </ul>
          {unfinishedCount > unfinishedFiles.length ? (
            <p className="text-muted-foreground text-xs">
              Showing the newest {formatInteger(unfinishedFiles.length)} of{' '}
              {formatInteger(unfinishedCount)}.
            </p>
          ) : null}
        </Section>
      ) : null}

      <Section
        title="Storage"
        description="Fitness files share quota with media uploads."
      >
        <div className="space-y-2">
          <StatStrip variant="summary" columns={3}>
            <StatCell
              label="Used"
              icon={HardDrive}
              value={formatFileSize(currentUsed)}
            />
            <StatCell
              label="Quota"
              icon={Gauge}
              value={formatFileSize(limit)}
            />
            <StatCell
              label="Fitness files"
              icon={Files}
              value={formatInteger(finishedCount + unfinishedCount)}
            />
          </StatStrip>
          <Progress
            value={percentUsed}
            aria-label="Storage quota used by fitness files"
          />
          <p className="text-muted-foreground text-xs font-mono tabular-nums">
            {percentUsed.toFixed(1)}% of your quota used
          </p>
        </div>
      </Section>

      {children}

      <Section
        title="Processed files"
        meta={`${formatInteger(finishedCount)} ${finishedCount === 1 ? 'file' : 'files'}`}
        actions={
          <ItemsPerPageDropdown
            itemsPerPage={itemsPerPage}
            onChange={handleItemsPerPageChange}
          />
        }
      >
        {unfinishedFiles.length === 0 ? retryErrorAlert : null}
        {copyStatus('processed')}
        {fitnessFiles.length === 0 ? (
          unfinishedFiles.length > 0 ? (
            <EmptyState icon={FileUp} title="No processed files yet">
              Files show up here once they finish processing.
            </EmptyState>
          ) : (
            <EmptyState icon={FileUp} title="No fitness files uploaded yet">
              Import a FIT, GPX, or TCX file above, or connect Strava, and its
              source file is kept here.
            </EmptyState>
          )
        ) : (
          <>
            <ul className="divide-y rounded-lg border">
              {fitnessFiles.map((fitnessFile) => {
                // Muted, not destructive: the activity imported — only its
                // route map is wrong. Retrying is offered on the post itself.
                // A non-primary file never owns the post's map.
                const showMapError =
                  Boolean(fitnessFile.mapError) &&
                  fitnessFile.isPrimary !== false
                return (
                  <FileRow
                    key={fitnessFile.id}
                    file={fitnessFile}
                    timeZone={timeZone}
                    badges={
                      showMapError ? (
                        <Badge tone="gray">
                          {fitnessFile.hasMapData
                            ? 'Route map out of date'
                            : 'No route map'}
                        </Badge>
                      ) : null
                    }
                    notes={
                      showMapError ? (
                        <p className="text-muted-foreground text-xs break-words">
                          {fitnessFile.mapError}
                        </p>
                      ) : null
                    }
                    idCopied={copiedId === fitnessFile.id}
                    copyFailed={copyFailedId === fitnessFile.id}
                    onCopyId={() => void handleCopyId(fitnessFile, 'processed')}
                    onDelete={(trigger) =>
                      handleDeleteClick(fitnessFile, trigger)
                    }
                  />
                )
              })}
            </ul>

            <FileListPagination
              currentPage={currentPage}
              itemsPerPage={itemsPerPage}
              totalItems={totalItems}
              onPageChange={goToPage}
            />
          </>
        )}
      </Section>
      <ConfirmDialog
        open={fileToDelete !== null}
        title={
          fileToDelete
            ? `Delete “${fileToDelete.fileName}”?`
            : 'Delete fitness file?'
        }
        description={
          fileToDelete?.statusId
            ? 'The file is removed from your storage, and its post loses the map and figures that came from it. This can’t be undone.'
            : 'The file is removed from your storage. This can’t be undone.'
        }
        confirmLabel="Delete"
        destructive
        errorTitle="Couldn’t delete the file"
        onCancel={() => setFileToDelete(null)}
        onConfirm={handleDeleteConfirm}
        returnFocusRef={deleteReturnFocusRef}
      >
        {fileToDelete ? (
          <p className="text-muted-foreground text-sm font-mono tabular-nums">
            {fileToDelete.fileType.toUpperCase()} ·{' '}
            {formatFileSize(fileToDelete.bytes)}
          </p>
        ) : null}
      </ConfirmDialog>
    </div>
  )
}
