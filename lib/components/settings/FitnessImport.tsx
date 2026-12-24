'use client'

import Link from 'next/link'
import { ChangeEvent, useEffect, useMemo, useRef, useState } from 'react'

import {
  FitnessImportBatchResult,
  getFitnessImportBatch,
  retryFitnessImportBatch,
  startFitnessImport
} from '@/lib/client'
import {
  describeNotStaged,
  isFitnessShareFile,
  isMediaShareFile
} from '@/lib/client/share-target/classify'
import {
  deleteStagedShare,
  honourPendingSharePurge,
  peekStagedShare,
  toShareFiles
} from '@/lib/client/share-target/shareTargetDb'
import { SHARE_PARAM } from '@/lib/client/share-target/useShareTargetIntake'
import { StorageFullText } from '@/lib/components/billing/StorageFullText'
import { VisibilitySelector } from '@/lib/components/post-box/visibility-selector'
import { ActorInfoBanner } from '@/lib/components/settings/ActorInfoBanner'
import {
  describeFitnessImportSummary,
  getFitnessImportFileError,
  getFitnessImportFileLabel,
  getFitnessImportFileState
} from '@/lib/components/settings/fitnessImportStatus'
import { Alert } from '@/lib/components/surface/Alert'
import { FormRow } from '@/lib/components/surface/FormRow'
import { Frame } from '@/lib/components/surface/Frame'
import { Section } from '@/lib/components/surface/Section'
import { Badge } from '@/lib/components/ui/badge'
import { Button } from '@/lib/components/ui/button'
import { Checkbox } from '@/lib/components/ui/checkbox'
import {
  ACCEPTED_FITNESS_FILE_EXTENSIONS,
  DEFAULT_FITNESS_MAX_FILE_SIZE
} from '@/lib/services/fitness-files/constants'
import { getMentionFromActorID } from '@/lib/types/domain/actorHelpers'
import { formatFileSize } from '@/lib/utils/formatFileSize'
import { MastodonVisibility } from '@/lib/utils/getVisibility'

interface FitnessImportProps {
  actorHandle?: string
}

const getStatusLink = (actorId: string, statusId: string) => {
  try {
    const actorMention = getMentionFromActorID(actorId, true)
    return `/${actorMention}/${encodeURIComponent(statusId)}`
  } catch {
    return null
  }
}

export function FitnessImport({ actorHandle }: FitnessImportProps) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [files, setFiles] = useState<File[]>([])
  const [visibility, setVisibility] = useState<MastodonVisibility>('public')
  // "Add to a matching post": unchecked on every visit, so an import makes new
  // posts unless the owner asks otherwise each time.
  const [matchExistingPosts, setMatchExistingPosts] = useState(false)
  // What the running batch was started with, so its Retry does the same thing
  // even if the box has been changed since.
  const [batchMatchesExistingPosts, setBatchMatchesExistingPosts] =
    useState(false)
  const [batchId, setBatchId] = useState<string | null>(null)
  const [batchResult, setBatchResult] =
    useState<FitnessImportBatchResult | null>(null)
  const [isImporting, setIsImporting] = useState(false)
  const [isRetrying, setIsRetrying] = useState(false)
  const [isPolling, setIsPolling] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Photos a share carried alongside two or more workouts: the batch importer
  // cannot take them, so it says so instead of dropping them silently.
  const [skippedMedia, setSkippedMedia] = useState(0)
  // Shared workouts over the upload limit, and files that are neither.
  const [skippedOversize, setSkippedOversize] = useState(0)
  const [skippedOther, setSkippedOther] = useState(0)
  // Files the worker refused before staging (over 20, or the 250 MiB budget).
  const [skippedNotStaged, setSkippedNotStaged] = useState(0)

  // Refused duplicates count as failed but are never retried, so the Retry
  // button counts only what a retry would retry.
  const failedCount =
    batchResult?.summary.retriable ?? batchResult?.summary.failed ?? 0
  const batchSummary = batchResult
    ? describeFitnessImportSummary(
        {
          total: batchResult.summary.total,
          completed: batchResult.summary.completed,
          failed: batchResult.summary.failed
        },
        { running: batchResult.status === 'pending' }
      )
    : null
  const selectedFileNames = useMemo(
    () => files.map((file) => file.name),
    [files]
  )

  useEffect(() => {
    if (!batchId || !isPolling) return

    let isActive = true

    const pollBatchStatus = async () => {
      try {
        const result = await getFitnessImportBatch(batchId)
        if (!isActive) return
        setBatchResult(result)
        if (result.status !== 'pending') {
          setIsPolling(false)
        }
      } catch (pollError) {
        if (!isActive) return
        const message =
          pollError instanceof Error
            ? pollError.message
            : 'Failed to load import status'
        setError(message)
        setIsPolling(false)
      }
    }

    void pollBatchStatus()
    const intervalId = window.setInterval(() => {
      void pollBatchStatus()
    }, 2_000)

    return () => {
      isActive = false
      window.clearInterval(intervalId)
    }
  }, [batchId, isPolling])

  const handleChooseFiles = () => {
    fileInputRef.current?.click()
  }

  // A share of two or more workouts (or the composer's "Batch import instead")
  // lands here with `?share=<id>`. Its workouts are preselected, with the same
  // extension and 50 MiB checks the composer's intake applies, and nothing is
  // uploaded until Import is pressed. The record (and the parameter) stay until
  // then, or until other files are chosen, so a reload shows them again.
  const shareIdRef = useRef<string | null>(null)
  // Deletes the staged share and strips `?share=` once it has been used or
  // replaced, as the composer's intake does.
  const releaseShare = (id = shareIdRef.current) => {
    shareIdRef.current = null
    if (id) void deleteStagedShare(id)
    stripShareParam()
  }

  // Strips `?share=` without touching the record: when a purge could not run,
  // nothing is read or deleted, as on /app.
  const stripShareParam = () => {
    const params = new URLSearchParams(window.location.search)
    if (!params.has(SHARE_PARAM)) return
    params.delete(SHARE_PARAM)
    const query = params.toString()
    // A null state, never `history.state`: Next takes a state carrying its
    // own marker for its own write and leaves the router on the address with
    // the parameter, which the next `router.refresh()` then puts back.
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`
    )
  }

  const shareReadRef = useRef(false)
  useEffect(() => {
    if (shareReadRef.current) return
    if (typeof window === 'undefined') return
    const id = new URLSearchParams(window.location.search).get(SHARE_PARAM)
    if (!id) return
    shareReadRef.current = true

    void (async () => {
      // As on /app: a failed sign-out's shares go first, and if they cannot,
      // nothing is read.
      if (!(await honourPendingSharePurge())) {
        stripShareParam()
        return
      }
      const share = await peekStagedShare(id)
      if (!share) {
        releaseShare(id)
        return
      }
      shareIdRef.current = id
      const shared = toShareFiles(share)
      const workouts = shared.filter(isFitnessShareFile)
      const fitting = workouts.filter(
        (file) => file.size <= DEFAULT_FITNESS_MAX_FILE_SIZE
      )
      const media = shared.filter(
        (file) => !isFitnessShareFile(file) && isMediaShareFile(file)
      ).length
      setFiles(fitting)
      setSkippedMedia(media)
      setSkippedOversize(workouts.length - fitting.length)
      setSkippedOther(shared.length - workouts.length - media)
      setSkippedNotStaged(share.skipped ?? 0)
    })()
  }, [])

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(event.target.files ?? [])
    if (selected.length === 0) return

    const invalid = selected.find((file) => {
      const lowerName = file.name.toLowerCase()
      return !ACCEPTED_FITNESS_FILE_EXTENSIONS.some((ext) =>
        lowerName.endsWith(ext)
      )
    })

    if (invalid) {
      setError(
        `Invalid file type: ${invalid.name}. Allowed: ${ACCEPTED_FITNESS_FILE_EXTENSIONS.join(', ')}`
      )
      return
    }

    setError(null)
    setFiles(selected)
    releaseShare()
    event.currentTarget.value = ''
  }

  const handleStartImport = async () => {
    if (files.length === 0 || isImporting) return

    setIsImporting(true)
    setError(null)

    // Shared files were read when the page opened; a sign-out in another tab
    // may have marked them for purging since. Check again before uploading.
    const shareId = shareIdRef.current
    if (
      shareId &&
      (!(await honourPendingSharePurge()) || !(await peekStagedShare(shareId)))
    ) {
      shareIdRef.current = null
      stripShareParam()
      setFiles([])
      setError('This share has expired. Share the files again to import them.')
      setIsImporting(false)
      return
    }

    try {
      const result = await startFitnessImport(files, visibility, {
        matchExistingPosts
      })
      releaseShare()
      setBatchMatchesExistingPosts(matchExistingPosts)
      setBatchId(result.batchId)
      setBatchResult(null)
      setIsPolling(true)
      setFiles([])
    } catch (importError) {
      const message =
        importError instanceof Error
          ? importError.message
          : 'Failed to start import'
      setError(message)
    } finally {
      setIsImporting(false)
    }
  }

  const handleRetry = async () => {
    if (!batchId || isRetrying) return

    setIsRetrying(true)
    setError(null)

    try {
      await retryFitnessImportBatch(batchId, visibility, {
        matchExistingPosts: batchMatchesExistingPosts
      })
      setIsPolling(true)
    } catch (retryError) {
      const message =
        retryError instanceof Error
          ? retryError.message
          : 'Failed to retry import'
      setError(message)
    } finally {
      setIsRetrying(false)
    }
  }

  return (
    <Section
      title="Import activities"
      description={
        <>
          Upload and import multiple <code>.fit</code>, <code>.gpx</code>, or{' '}
          <code>.tcx</code> files in one batch.
        </>
      }
    >
      {actorHandle && <ActorInfoBanner actorHandle={actorHandle} />}
      {skippedMedia > 0 ? (
        <Alert tone="info" title="Photos weren't imported">
          {skippedMedia} shared{' '}
          {skippedMedia === 1 ? 'photo was' : 'photos were'} left out. Add them
          to a post from the composer instead.
        </Alert>
      ) : null}
      {skippedOversize + skippedOther + skippedNotStaged > 0 ? (
        <Alert tone="info" title="Some shared files were skipped">
          {[
            skippedOversize > 0
              ? `${skippedOversize} ${skippedOversize === 1 ? 'workout is' : 'workouts are'} over the ${formatFileSize(DEFAULT_FITNESS_MAX_FILE_SIZE)} limit`
              : null,
            skippedOther > 0
              ? `${skippedOther} ${skippedOther === 1 ? 'file is not a' : 'files are not'} .fit, .gpx or .tcx ${skippedOther === 1 ? 'file' : 'files'}`
              : null,
            skippedNotStaged > 0 ? describeNotStaged(skippedNotStaged) : null
          ]
            .filter(Boolean)
            .join('; ')}
        </Alert>
      ) : null}
      <Frame
        form
        footer={
          <div className="flex justify-end">
            <Button
              type="button"
              onClick={handleStartImport}
              disabled={files.length === 0 || isImporting}
            >
              {isImporting
                ? 'Importing…'
                : `Import ${files.length || ''}`.trim()}
            </Button>
          </div>
        }
      >
        <input
          ref={fileInputRef}
          id="fitnessImportFiles"
          type="file"
          multiple
          className="hidden"
          accept={ACCEPTED_FITNESS_FILE_EXTENSIONS.join(',')}
          disabled={isImporting}
          onChange={handleFileChange}
        />

        <FormRow
          label="Files"
          htmlFor="fitnessImportFiles"
          hint="Choose one or more files to import."
        >
          {({ describedBy, labelledBy }) => (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="button"
                  id="fitnessImportChooseFiles"
                  variant="outline"
                  onClick={handleChooseFiles}
                  disabled={isImporting}
                  aria-labelledby={`${labelledBy} fitnessImportChooseFiles`}
                  aria-describedby={describedBy}
                >
                  Choose files
                </Button>
                <span className="text-sm text-muted-foreground">
                  {selectedFileNames.length === 0
                    ? 'No files chosen'
                    : `${selectedFileNames.length} ${selectedFileNames.length === 1 ? 'file' : 'files'} chosen`}
                </span>
              </div>
              {selectedFileNames.length > 0 && (
                <ul className="space-y-1 text-sm text-muted-foreground">
                  {selectedFileNames.map((name, index) => (
                    <li key={`${name}-${index}`} className="break-all">
                      {name}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </FormRow>

        <FormRow label="Visibility" hint="Who can see the imported activities.">
          {({ describedBy, labelledBy }) => (
            <div
              role="group"
              aria-labelledby={labelledBy}
              aria-describedby={describedBy}
            >
              <VisibilitySelector
                appearance="field"
                visibility={visibility}
                onVisibilityChange={setVisibility}
              />
            </div>
          )}
        </FormRow>

        <FormRow
          label="Existing posts"
          hint="A file that matches one of your activity posts is added to it as another recording."
        >
          {({ describedBy }) => (
            <div className="flex items-start gap-2.5">
              <Checkbox
                id="fitnessImportMatchExisting"
                className="mt-0.5"
                checked={matchExistingPosts}
                disabled={isImporting}
                aria-describedby={
                  [describedBy, 'fitnessImportMatchExistingDetail']
                    .filter(Boolean)
                    .join(' ') || undefined
                }
                onChange={(event) =>
                  setMatchExistingPosts(event.target.checked)
                }
              />
              <div className="text-sm">
                <label
                  htmlFor="fitnessImportMatchExisting"
                  className="font-medium"
                >
                  Add to a matching post
                </label>
                <p
                  id="fitnessImportMatchExistingDetail"
                  className="text-xs text-muted-foreground"
                >
                  Matches when the recordings overlap by 80% or more. Left
                  unchecked, no file joins a post you already have.
                </p>
              </div>
            </div>
          )}
        </FormRow>
      </Frame>

      {(batchResult || error) && (
        <div className="space-y-3">
          {batchResult && batchSummary && (
            <>
              {/* How it went in words, as a standalone Alert above the list
                  of files; each failed file says why on its own row. */}
              <Alert
                tone={batchSummary.tone}
                title={batchSummary.title}
                action={
                  failedCount > 0 ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleRetry}
                      disabled={isRetrying}
                    >
                      {isRetrying
                        ? 'Retrying…'
                        : `Retry ${failedCount === 1 ? 'the failed file' : `${failedCount} failed files`}`}
                    </Button>
                  ) : undefined
                }
              >
                {batchSummary.detail}
              </Alert>

              <ul
                aria-label="Imported files"
                className="divide-y rounded-lg border"
              >
                {batchResult.files.map((file) => {
                  const fileState = getFitnessImportFileState(file)
                  const fileLabel = getFitnessImportFileLabel(fileState)
                  const fileError = getFitnessImportFileError(file)
                  const statusLink = file.statusId
                    ? getStatusLink(file.actorId, file.statusId)
                    : null

                  return (
                    <li
                      key={file.id}
                      className="flex flex-col gap-1 px-3 py-2 text-sm"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={fileLabel.tone}>{fileLabel.label}</Badge>
                        <span className="min-w-0 break-all font-medium">
                          {file.fileName}
                        </span>
                        <span className="text-xs uppercase text-muted-foreground">
                          {file.fileType}
                        </span>
                        {file.isPrimary && (
                          <span className="text-xs text-muted-foreground">
                            Primary recording
                          </span>
                        )}
                        {batchMatchesExistingPosts &&
                          file.joinedExistingPost && (
                            <span className="text-xs text-muted-foreground">
                              Added to an existing post
                            </span>
                          )}
                        {statusLink && (
                          <Link
                            href={statusLink}
                            className="text-xs text-primary-text hover:underline"
                          >
                            View post
                          </Link>
                        )}
                      </div>
                      {fileError && (
                        <p className="text-destructive-text text-xs">
                          <span className="sr-only">Why it failed: </span>
                          {fileError}
                        </p>
                      )}
                    </li>
                  )
                })}
              </ul>
            </>
          )}

          {error && (
            <Alert title="We couldn’t import these files">
              <StorageFullText>{error}</StorageFullText>
            </Alert>
          )}
        </div>
      )}
    </Section>
  )
}
