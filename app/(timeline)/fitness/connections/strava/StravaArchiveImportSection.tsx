'use client'

import Link from 'next/link'
import { FC, useEffect, useRef, useState } from 'react'

import {
  ActiveStravaArchiveImport,
  ApiRequestError,
  FitnessImportBatchResult,
  cancelStravaArchiveImport,
  getActiveStravaArchiveImport,
  getFitnessImportBatch,
  retryStravaArchiveImport,
  startStravaArchiveImport
} from '@/lib/client'
import { VisibilitySelector } from '@/lib/components/post-box/visibility-selector'
import { describeFitnessImportSummary } from '@/lib/components/settings/fitnessImportStatus'
import { Alert } from '@/lib/components/surface/Alert'
import { FormRow } from '@/lib/components/surface/FormRow'
import { Frame } from '@/lib/components/surface/Frame'
import { Section } from '@/lib/components/surface/Section'
import { Button } from '@/lib/components/ui/button'
import { MastodonVisibility } from '@/lib/utils/getVisibility'

const ACTIVITY_NOUN = { singular: 'activity', plural: 'activities' }

const MAX_ARCHIVE_BATCH_NOT_READY_POLLS = 90

interface Props {
  actorHandle?: string
}

export const StravaArchiveImportSection: FC<Props> = ({ actorHandle }) => {
  const archiveInputRef = useRef<HTMLInputElement>(null)
  const [archiveFile, setArchiveFile] = useState<File | null>(null)
  const [archiveVisibility, setArchiveVisibility] =
    useState<MastodonVisibility>('private')
  const [archiveBatchId, setArchiveBatchId] = useState<string | null>(null)
  const [archiveBatchResult, setArchiveBatchResult] =
    useState<FitnessImportBatchResult | null>(null)
  const [isArchiveImporting, setIsArchiveImporting] = useState(false)
  const [isArchiveActionLoading, setIsArchiveActionLoading] = useState(false)
  const [isArchivePolling, setIsArchivePolling] = useState(false)
  const [isUploading, setIsUploading] = useState(false)
  const [archiveMessage, setArchiveMessage] = useState<{
    tone: 'info' | 'success' | 'warning'
    text: string
  } | null>(null)
  const [archiveError, setArchiveError] = useState('')
  const [activeArchiveImport, setActiveArchiveImport] =
    useState<ActiveStravaArchiveImport | null>(null)

  const hasLockedArchiveImport =
    activeArchiveImport?.status === 'importing' ||
    activeArchiveImport?.status === 'failed'
  const isArchiveControlsDisabled =
    isArchiveImporting || isArchiveActionLoading || hasLockedArchiveImport

  const syncActiveArchiveImportState = async ({
    showLoadError
  }: {
    showLoadError: boolean
  }): Promise<ActiveStravaArchiveImport | null> => {
    try {
      const response = await getActiveStravaArchiveImport()
      const activeImport = response.activeImport

      setActiveArchiveImport(activeImport)
      if (activeImport) {
        setArchiveBatchId(activeImport.batchId)
      }

      if (!activeImport) {
        return null
      }

      if (activeImport.status === 'importing') {
        setArchiveError('')
        setArchiveMessage({
          tone: 'info',
          text: 'A Strava archive import is currently running.'
        })
      } else {
        const failedMessage =
          activeImport.lastError ||
          activeImport.firstFailureMessage ||
          'Strava archive import failed. Retry or cancel before importing a new archive.'
        setArchiveError(failedMessage)
        setArchiveMessage(null)
      }

      return activeImport
    } catch (archiveStateError) {
      if (showLoadError) {
        const loadMessage =
          archiveStateError instanceof Error
            ? archiveStateError.message
            : 'Failed to load Strava archive import state'
        setArchiveError(loadMessage)
      }
      return null
    }
  }

  useEffect(() => {
    const loadInitialState = async () => {
      const activeImport = await syncActiveArchiveImportState({
        showLoadError: true
      })
      if (activeImport?.status === 'importing') {
        setIsArchivePolling(true)
      }
    }

    void loadInitialState()
  }, [])

  useEffect(() => {
    if (!archiveBatchId || !isArchivePolling) return

    let isActive = true
    let notReadyCount = 0
    let timeoutId: ReturnType<typeof setTimeout> | null = null

    const scheduleNextPoll = () => {
      if (!isActive) return

      timeoutId = setTimeout(() => {
        void pollArchiveImportBatch()
      }, 2_000)
    }

    const pollArchiveImportBatch = async () => {
      try {
        const result = await getFitnessImportBatch(archiveBatchId)
        if (!isActive) return

        setArchiveBatchResult(result)
        if (result.status !== 'pending') {
          setIsArchivePolling(false)
          const activeImport = await syncActiveArchiveImportState({
            showLoadError: false
          })
          if (activeImport?.status === 'failed') {
            return
          }

          setArchiveMessage(
            result.status === 'completed'
              ? { tone: 'success', text: 'Strava archive import completed.' }
              : {
                  tone: 'warning',
                  text: 'Strava archive import finished with partial failures.'
                }
          )
          setArchiveError('')
          return
        }
      } catch (pollError) {
        if (!isActive) return

        const isBatchNotReady =
          pollError instanceof ApiRequestError && pollError.status === 404
        const pollMessage =
          pollError instanceof Error
            ? pollError.message
            : 'Failed to load Strava archive import progress'

        if (
          isBatchNotReady &&
          notReadyCount < MAX_ARCHIVE_BATCH_NOT_READY_POLLS
        ) {
          notReadyCount += 1
          scheduleNextPoll()
          return
        }

        setArchiveError(pollMessage)
        setIsArchivePolling(false)
        return
      }

      scheduleNextPoll()
    }

    void pollArchiveImportBatch()

    return () => {
      isActive = false
      if (timeoutId !== null) {
        clearTimeout(timeoutId)
      }
    }
  }, [archiveBatchId, isArchivePolling])

  const handleArchiveFileChange = (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.currentTarget.files?.[0] ?? null
    if (!file) {
      setArchiveFile(null)
      return
    }

    if (!file.name.toLowerCase().endsWith('.zip')) {
      setArchiveError('Please select a valid Strava export ZIP archive.')
      setArchiveFile(null)
      event.currentTarget.value = ''
      return
    }

    setArchiveError('')
    setArchiveFile(file)
  }

  const handleStartArchiveImport = async () => {
    if (!archiveFile || isArchiveControlsDisabled) {
      return
    }

    setArchiveError('')
    setArchiveMessage(null)
    setArchiveBatchResult(null)
    setIsArchiveImporting(true)
    setIsUploading(true)
    setArchiveMessage({
      tone: 'info',
      text: 'Uploading archive to storage…'
    })

    // Give React a tick to render the uploading state
    await new Promise((resolve) => setTimeout(resolve, 0))

    try {
      const result = await startStravaArchiveImport(
        archiveFile,
        archiveVisibility
      )
      setArchiveBatchId(result.batchId)
      setArchiveMessage({
        tone: 'success',
        text: 'Strava archive uploaded. Import started in the background.'
      })
      setArchiveFile(null)
      const activeImport = await syncActiveArchiveImportState({
        showLoadError: false
      })
      if (activeImport?.status === 'importing') {
        setIsArchivePolling(true)
      }
    } catch (archiveImportError) {
      const archiveImportMessage =
        archiveImportError instanceof Error
          ? archiveImportError.message
          : 'Failed to import Strava archive'
      setArchiveError(archiveImportMessage)
    } finally {
      setIsArchiveImporting(false)
      setIsUploading(false)
    }
  }

  const handleRetryArchiveImport = async () => {
    if (activeArchiveImport?.status !== 'failed' || isArchiveActionLoading) {
      return
    }

    setArchiveError('')
    setArchiveMessage(null)
    setIsArchiveActionLoading(true)

    try {
      const result = await retryStravaArchiveImport()
      setActiveArchiveImport(result.activeImport)
      if (result.activeImport) {
        setArchiveBatchId(result.activeImport.batchId)
      }
      setArchiveBatchResult(null)
      setIsArchivePolling(true)
      setArchiveMessage({
        tone: 'info',
        text: 'Retrying Strava archive import…'
      })
    } catch (retryError) {
      const retryMessage =
        retryError instanceof Error
          ? retryError.message
          : 'Failed to retry Strava archive import'
      setArchiveError(retryMessage)
    } finally {
      setIsArchiveActionLoading(false)
    }
  }

  const handleCancelArchiveImport = async () => {
    if (!activeArchiveImport || isArchiveActionLoading) {
      return
    }

    setArchiveError('')
    setArchiveMessage(null)
    setIsArchiveActionLoading(true)

    try {
      await cancelStravaArchiveImport()
      setActiveArchiveImport(null)
      setArchiveFile(null)
      setIsArchivePolling(false)
      setArchiveBatchId(null)
      setArchiveMessage({
        tone: 'success',
        text: 'Cancelled remaining archive import. Already imported activities were kept.'
      })
    } catch (cancelError) {
      const cancelMessage =
        cancelError instanceof Error
          ? cancelError.message
          : 'Failed to cancel Strava archive import'
      setArchiveError(cancelMessage)
    } finally {
      setIsArchiveActionLoading(false)
    }
  }

  const importButtonLabel = isUploading
    ? 'Uploading…'
    : isArchiveImporting
      ? 'Starting import…'
      : 'Import archive'

  // The running (or failed) archive import counts activities; once it is
  // gone, the finished batch counts its files.
  const archiveProgress = activeArchiveImport
    ? {
        summary: describeFitnessImportSummary(
          {
            total: activeArchiveImport.totalActivitiesCount,
            completed: activeArchiveImport.completedActivitiesCount,
            failed: activeArchiveImport.failedActivitiesCount
          },
          {
            running: activeArchiveImport.status === 'importing',
            stopped: activeArchiveImport.status === 'failed'
          },
          ACTIVITY_NOUN
        ),
        failed: activeArchiveImport.failedActivitiesCount,
        completed: activeArchiveImport.completedActivitiesCount
      }
    : archiveBatchResult
      ? {
          summary: describeFitnessImportSummary(
            {
              total: archiveBatchResult.summary.total,
              completed: archiveBatchResult.summary.completed,
              failed: archiveBatchResult.summary.failed
            },
            { running: archiveBatchResult.status === 'pending' },
            ACTIVITY_NOUN
          ),
          failed: archiveBatchResult.summary.failed,
          completed: archiveBatchResult.summary.completed
        }
      : null

  return (
    <Section
      title="Import Strava archive"
      description={
        <>
          Upload your Strava export <code>.zip</code>. This imports activities
          and attached media as posts on this server.
        </>
      }
    >
      <Frame
        form
        footer={
          <div className="flex flex-wrap items-center justify-end gap-2">
            {activeArchiveImport?.status === 'failed' && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleRetryArchiveImport}
                  disabled={isArchiveActionLoading}
                >
                  {isArchiveActionLoading ? 'Retrying…' : 'Retry and continue'}
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  onClick={handleCancelArchiveImport}
                  disabled={isArchiveActionLoading}
                >
                  {isArchiveActionLoading
                    ? 'Cancelling…'
                    : 'Cancel and remove archive'}
                </Button>
              </>
            )}
            <Button
              type="button"
              onClick={handleStartArchiveImport}
              disabled={!archiveFile || isArchiveControlsDisabled}
            >
              {importButtonLabel}
            </Button>
          </div>
        }
      >
        <input
          ref={archiveInputRef}
          id="archiveFile"
          type="file"
          className="hidden"
          accept=".zip,application/zip,application/x-zip-compressed"
          onChange={handleArchiveFileChange}
          disabled={isArchiveControlsDisabled}
        />

        <FormRow
          label="Archive file"
          htmlFor="archiveFile"
          hint={`Archive import always applies to ${actorHandle || 'your current profile'}.`}
        >
          {({ describedBy, labelledBy }) => (
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                id="archiveFileChoose"
                variant="outline"
                onClick={() => archiveInputRef.current?.click()}
                disabled={isArchiveControlsDisabled}
                aria-labelledby={`${labelledBy} archiveFileChoose`}
                aria-describedby={describedBy}
              >
                Choose file
              </Button>
              <span className="text-muted-foreground min-w-0 text-sm break-all">
                {archiveFile ? archiveFile.name : 'No file chosen'}
              </span>
            </div>
          )}
        </FormRow>

        <FormRow label="Visibility">
          {({ labelledBy }) => (
            <div role="group" aria-labelledby={labelledBy}>
              <VisibilitySelector
                appearance="field"
                visibility={archiveVisibility}
                onVisibilityChange={setArchiveVisibility}
              />
            </div>
          )}
        </FormRow>
      </Frame>

      {(activeArchiveImport ||
        archiveBatchResult ||
        archiveError ||
        archiveMessage) && (
        <div className="space-y-3">
          {archiveProgress ? (
            // How far it got in words, not the batch id and raw counters.
            <div
              data-testid="archive-import-progress"
              className="text-muted-foreground space-y-1 text-sm"
            >
              <p>
                <span className="text-foreground font-medium">
                  {archiveProgress.summary.title}
                </span>
                {archiveProgress.summary.detail
                  ? ` ${archiveProgress.summary.detail}`
                  : null}
              </p>
              {/* Nothing imported and nothing failed: Files has nothing of it. */}
              {archiveProgress.failed > 0 || archiveProgress.completed > 0 ? (
                <p>
                  {archiveProgress.failed > 0
                    ? // An activity that failed before its file was stored has
                      // no row in Files, so this promises only what Files shows.
                      'Failed activities whose file was saved are listed with the reason in '
                    : 'Imported activities are listed in '}
                  <Link href="/fitness/files" className="underline">
                    Files
                  </Link>
                  .
                </p>
              ) : null}
            </div>
          ) : null}

          {archiveError && <Alert title={archiveError} />}
          {archiveMessage && (
            <Alert tone={archiveMessage.tone} title={archiveMessage.text} />
          )}
        </div>
      )}
    </Section>
  )
}
