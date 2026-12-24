'use client'

import { Loader2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import {
  type ApplyToPosts,
  MediaEditError,
  type MediaEditSaveResult,
  type MediaEditState,
  getMediaEdit,
  getMediaEditSourceUrl,
  revertMediaEdit,
  saveMediaEdit
} from '@/lib/client/mediaEdit'
import { StorageFullText } from '@/lib/components/billing/StorageFullText'
import { Alert } from '@/lib/components/surface/Alert'
import { Button } from '@/lib/components/ui/button'
import { ConfirmDialog } from '@/lib/components/ui/confirm-dialog'
import { Dialog, DialogContent } from '@/lib/components/ui/dialog'
import { Tabs } from '@/lib/components/ui/tabs'
import { ANIMATED_MEDIA_NOT_EDITABLE_ERROR } from '@/lib/services/medias/edit/editable'
import {
  MAX_SOURCE_PIXELS,
  NEUTRAL_RECIPE,
  type Recipe,
  getEffectiveMaskIds,
  isNeutralRecipe,
  isSameMasks,
  isSameRender,
  normalizeRecipe,
  parseStoredRecipe
} from '@/lib/services/medias/edit/recipe'
import type {
  AdjustmentKey,
  CropRect,
  Geometry
} from '@/lib/services/medias/edit/recipe'
import type {
  MediaDetailsEntity,
  MediaStorageSaveFileOutput
} from '@/lib/services/medias/types'

import { EditorPanel } from './EditorPanel'
import { EditorPhoneControls } from './EditorPhoneControls'
import { EditorStage } from './EditorStage'
import { EditorTopBar } from './EditorTopBar'
import { SavePrompt } from './SavePrompt'
import {
  CONTROLS_BY_KEY,
  type ControlGroup,
  controlsIn
} from './adjustmentControls'
import {
  type EditFailure,
  describeEditError,
  isOwnSave,
  withNetworkRetry
} from './editErrors'
import type { EditorControls } from './editorControls'
import { setAdjustment, withGeometry } from './editorRecipe'
import { AUTO_KEYS, computeAuto } from './engine/auto'
import { exportRecipe } from './engine/exportImage'
import { loadSource } from './engine/loadSource'
import { MaskStageLayer } from './masks/MaskStageLayer'
import { loadMaskRasters } from './masks/loadMasks'
import { MASK_COPY } from './masks/maskCopy'
import {
  getRasters,
  sameEffectiveRasters,
  sameRasters,
  withRasters
} from './masks/maskRaster'
import { getMaskName, removeMask } from './masks/maskRecipe'
import { buildMaskParts } from './masks/maskUpload'
import { useMasks } from './masks/useMasks'
import { useAiEnhance } from './useAiEnhance'
import { useEditorHistory } from './useEditorHistory'
import { useEditorShortcuts } from './useEditorShortcuts'
import { useIsDesktop } from './useIsDesktop'
import { type EditorTab, useRenderer } from './useRenderer'

export interface EditedPosts {
  updated: string[]
  skipped: string[]
}

interface Props {
  mediaId: string
  /** The owner details the media dialog holds, for the camera line. */
  details?: MediaDetailsEntity | null
  onClose: () => void
  /** Called once a save or revert went through; the caller closes the editor. */
  onSaved: (media: MediaStorageSaveFileOutput, posts: EditedPosts) => void
}

type Phase = 'loading' | 'ready' | 'saving' | 'error'

const NO_POSTS: EditedPosts = { updated: [], skipped: [] }

const describeAuto = (count: number) =>
  count === 0
    ? 'Looks good already'
    : `${count} ${count === 1 ? 'change' : 'changes'}`

/**
 * The full-screen photo editor. It loads the saved recipe and the original,
 * keeps the history, renders the preview, and saves the rendered result.
 */
export const PhotoEditorDialog = ({
  mediaId,
  details,
  onClose,
  onSaved
}: Props) => {
  const isDesktop = useIsDesktop()
  const history = useEditorHistory(NEUTRAL_RECIPE)
  const [phase, setPhase] = useState<Phase>('loading')
  // Masks whose image could not be read, and whether any of them drew.
  const [lostMasks, setLostMasks] = useState({ count: 0, drawing: false })
  const [loadError, setLoadError] = useState<string | null>(null)
  const [tooLarge, setTooLarge] = useState(false)
  const [notEditable, setNotEditable] = useState(false)
  const [loadVersion, setLoadVersion] = useState(0)
  const [editState, setEditState] = useState<MediaEditState | null>(null)
  const [baseline, setBaseline] = useState<Recipe>(NEUTRAL_RECIPE)
  // What the editor opened with: the baseline without the masks it lost.
  const [opened, setOpened] = useState<Recipe>(NEUTRAL_RECIPE)
  const [bitmap, setBitmap] = useState<ImageBitmap | null>(null)
  const [tab, setTab] = useState<EditorTab>('adjust')
  const [phoneCategory, setPhoneCategory] = useState<ControlGroup>('light')
  const [selectedControl, setSelectedControl] =
    useState<AdjustmentKey>('exposure')
  const [maskControl, setMaskControl] = useState('exposure')
  const [comparing, setComparingState] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const [autoStatus, setAutoStatus] = useState<string | null>(null)
  const [promptOpen, setPromptOpen] = useState(false)
  const [discardOpen, setDiscardOpen] = useState(false)
  const [reloadOpen, setReloadOpen] = useState(false)
  const [failure, setFailure] = useState<EditFailure | null>(null)

  const containerRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const bitmapRef = useRef<ImageBitmap | null>(null)

  const { reset: resetHistory } = history
  const present = history.present
  const ready = phase === 'ready'
  const saving = phase === 'saving'

  // ---- Changes -----------------------------------------------------------

  const change = useCallback(
    (next: Recipe, coalesceKey?: string) => {
      setAutoStatus(null)
      history.set(next, { coalesceKey })
    },
    [history]
  )

  const sourceSize = useMemo(
    () => ({
      width: editState?.edit.source.width ?? 1,
      height: editState?.edit.source.height ?? 1
    }),
    [editState]
  )
  const edited = Boolean(editState?.edit.editedAt || editState?.edit.recipe)

  const maskTools = useMasks({
    recipe: present,
    onChange: change,
    source: sourceSize,
    bitmap,
    focus: editState?.media.meta?.focus ?? null,
    storedGeometry: edited ? baseline.geometry : null,
    model: editState?.capabilities.subjectModel ?? null,
    disabled: !ready,
    announce: setAnnouncement
  })

  // The mask pixels the preview draws: the recipe's, with a stroke in progress.
  const { live: liveRaster } = maskTools
  const presentRasters = getRasters(present)
  const previewRasters = useMemo(
    () =>
      liveRaster
        ? { ...presentRasters, [liveRaster.id]: liveRaster.raster }
        : presentRasters,
    [liveRaster, presentRasters]
  )
  const overlay =
    tab === 'masks' && maskTools.overlayVisible && maskTools.selectedId
      ? {
          maskId: maskTools.selectedId,
          remove:
            maskTools.mode === 'remove' ||
            (maskTools.mode === 'brush' && maskTools.brushErase)
        }
      : null

  const renderer = useRenderer({
    containerRef,
    canvasRef,
    bitmap,
    recipe: present,
    rasters: previewRasters,
    tab,
    overlay
  })

  const ai = useAiEnhance({
    mediaId,
    available: true,
    model: null,
    bitmap,
    recipe: present,
    onChange: change,
    disabled: !ready,
    announce: setAnnouncement,
    resetKey: loadVersion,
    getStats: renderer.getAutoStats
  })

  // Load the saved recipe and the unedited original.
  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    ;(async () => {
      try {
        const state = await getMediaEdit(mediaId)
        if (cancelled) return
        const { width, height } = state.edit.source
        if (width * height > MAX_SOURCE_PIXELS) {
          setTooLarge(true)
          setPhase('error')
          return
        }
        const decoded = await loadSource(
          getMediaEditSourceUrl(mediaId),
          controller.signal,
          { width, height }
        )
        if (cancelled) {
          decoded.close?.()
          return
        }
        const stored = state.edit.recipe
          ? parseStoredRecipe(JSON.stringify(state.edit.recipe))
          : null
        const { rasters, failed } = await loadMaskRasters(
          stored,
          state.edit.masks ?? [],
          controller.signal
        )
        if (cancelled) {
          decoded.close?.()
          return
        }
        // The baseline is what is saved. A mask whose image cannot be read is
        // left out of what is edited (with the masks on top of it), so the
        // photo still opens and can be adjusted or reverted; saving it
        // removes the mask.
        const start = withRasters(stored ?? NEUTRAL_RECIPE, rasters)
        const working = failed.reduce(
          (recipe, id) => removeMask(recipe, id),
          start
        )
        bitmapRef.current?.close?.()
        bitmapRef.current = decoded
        setBitmap(decoded)
        setEditState(state)
        setBaseline(start)
        setOpened(working)
        const drawing = getEffectiveMaskIds(start)
        setLostMasks({
          count: failed.length,
          drawing: failed.some((id) => drawing.has(id))
        })
        resetHistory(working)
        setPhase('ready')
      } catch (error) {
        if (cancelled) return
        // An animated image is refused for good (a post attachment does not
        // mark it, so the pill still shows); say so instead of offering a retry.
        // Any other failure, a generic 422 included, may be transient.
        const animated =
          error instanceof MediaEditError &&
          error.error === ANIMATED_MEDIA_NOT_EDITABLE_ERROR
        setNotEditable(animated)
        setLoadError(
          animated
            ? ANIMATED_MEDIA_NOT_EDITABLE_ERROR
            : "Couldn't load the photo."
        )
        setPhase('error')
      }
    })()
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [mediaId, loadVersion, resetHistory])

  useEffect(
    () => () => {
      bitmapRef.current?.close?.()
      bitmapRef.current = null
    },
    []
  )

  // A change the owner would lose on Cancel: against what the editor opened
  // with, so a lost mask the owner never touched is not an edit.
  const dirty =
    ready &&
    (!isSameRender(present, opened) ||
      !sameRasters(getRasters(present), getRasters(opened)) ||
      !isSameMasks(present, opened))
  // A change that moves a pixel. A mask with no adjustment draws nothing, so
  // adding one (or painting it) does not enable Save until a slider moves.
  const rendersDifferently =
    ready &&
    (!isSameRender(present, baseline) ||
      !sameEffectiveRasters(present, baseline))
  const revertsToOriginal = isNeutralRecipe(present) && edited
  const canSave = rendersDifferently && (!isNeutralRecipe(present) || edited)
  const statusCount = editState?.usage.statusCount ?? 0

  const onAdjust = useCallback(
    (key: AdjustmentKey, value: number) =>
      change(setAdjustment(present, key, value), key),
    [change, present]
  )

  const onGeometryChange = useCallback(
    (geometry: Geometry, coalesceKey?: string) =>
      change(withGeometry(present, geometry), coalesceKey),
    [change, present]
  )

  const onCropChange = useCallback(
    (crop: CropRect) => onGeometryChange({ ...present.geometry, crop }, 'crop'),
    [onGeometryChange, present.geometry]
  )

  const onResetGroups = useCallback(
    (groups: ControlGroup[]) => {
      const adjustments = { ...present.adjustments }
      for (const control of controlsIn(...groups))
        delete adjustments[control.key]
      change({ ...present, adjustments })
    },
    [change, present]
  )

  const onAuto = useCallback(() => {
    const stats = renderer.getAutoStats()
    if (!stats) return
    const auto = computeAuto(stats)
    const adjustments = { ...present.adjustments }
    for (const key of AUTO_KEYS) delete adjustments[key]
    let count = 0
    for (const key of AUTO_KEYS) {
      if (auto[key] !== 0) {
        adjustments[key] = auto[key]
        count += 1
      }
    }
    history.set({ ...present, adjustments })
    setAutoStatus(describeAuto(count))
    setAnnouncement(
      `Auto applied ${count} ${count === 1 ? 'change' : 'changes'}`
    )
  }, [history, present, renderer])

  const setComparing = useCallback((next: boolean) => {
    setComparingState((current) => {
      if (current !== next) {
        setAnnouncement(next ? 'Showing original' : 'Showing edit')
      }
      return next
    })
  }, [])

  const onUndo = useCallback(() => {
    setAutoStatus(null)
    history.undo()
  }, [history])
  const onRedo = useCallback(() => {
    setAutoStatus(null)
    history.redo()
  }, [history])

  // ---- Saving ------------------------------------------------------------

  const runSave = useCallback(
    async (applyToPosts?: ApplyToPosts) => {
      if (!editState || !bitmapRef.current) return
      setPhase('saving')
      setFailure(null)
      const saveId = crypto.randomUUID()
      const baseVersion = editState.edit.version
      try {
        let result: MediaEditSaveResult
        if (revertsToOriginal) {
          result = await withNetworkRetry(() =>
            revertMediaEdit(mediaId, { baseVersion, saveId, applyToPosts })
          )
        } else {
          const recipe = normalizeRecipe(present)
          // The render reads the mask pixels off the recipe it is given.
          const blob = await exportRecipe(
            bitmapRef.current,
            withRasters(recipe, getRasters(present))
          )
          const masks = await buildMaskParts(present, baseline)
          result = await withNetworkRetry(() =>
            saveMediaEdit(mediaId, {
              blob,
              recipe,
              baseVersion,
              saveId,
              applyToPosts,
              masks
            })
          )
        }
        onSaved(result.media, result.posts ?? NO_POSTS)
      } catch (error) {
        if (isOwnSave(error, saveId)) {
          // The first attempt landed and only its answer was lost.
          try {
            const fresh = await getMediaEdit(mediaId)
            onSaved(fresh.media, NO_POSTS)
            return
          } catch (refetchError) {
            setFailure(describeEditError(refetchError))
            setPhase('ready')
            return
          }
        }
        setFailure(describeEditError(error))
        setPhase('ready')
      }
    },
    [baseline, editState, mediaId, onSaved, present, revertsToOriginal]
  )

  const onSave = useCallback(() => {
    if (!ready || !canSave) return
    if (statusCount > 0) setPromptOpen(true)
    else void runSave(undefined)
  }, [canSave, ready, runSave, statusCount])

  const requestCancel = useCallback(() => {
    if (saving) return
    if (dirty) setDiscardOpen(true)
    else onClose()
  }, [dirty, onClose, saving])

  const reload = useCallback(() => {
    setFailure(null)
    setPhase('loading')
    setBitmap(null)
    setLoadVersion((value) => value + 1)
  }, [])

  const dialogsOpen = promptOpen || discardOpen || reloadOpen
  useEditorShortcuts(true, {
    active: ready && !dialogsOpen,
    undo: onUndo,
    redo: onRedo,
    save: onSave,
    setComparing
  })

  // ---- Layout ------------------------------------------------------------

  const controls = useMemo<EditorControls | null>(
    () =>
      editState
        ? {
            recipe: present,
            source: {
              width: editState.edit.source.width,
              height: editState.edit.source.height
            },
            disabled: !ready,
            onAdjust,
            onGestureStart: history.beginGesture,
            onGestureEnd: history.endGesture,
            onResetGroups,
            onAuto,
            autoStatus,
            onGeometryChange,
            masks: maskTools,
            ai
          }
        : null,
    [
      editState,
      present,
      ready,
      onAdjust,
      history.beginGesture,
      history.endGesture,
      onResetGroups,
      onAuto,
      autoStatus,
      onGeometryChange,
      maskTools,
      ai
    ]
  )

  const failureAlert = failure ? (
    <Alert
      title={<StorageFullText>{failure.message}</StorageFullText>}
      action={
        failure.reload ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => (dirty ? setReloadOpen(true) : reload())}
          >
            Reload
          </Button>
        ) : undefined
      }
    />
  ) : null

  const lostMasksAlert =
    lostMasks.count > 0 ? (
      <Alert
        title={
          lostMasks.drawing
            ? lostMasks.count === 1
              ? "A saved mask couldn't be loaded, so it is left out of this edit and is removed when you save. Try again, or Cancel to keep things as they are."
              : "Some saved masks couldn't be loaded, so they are left out of this edit and are removed when you save. Try again, or Cancel to keep things as they are."
            : lostMasks.count === 1
              ? "A saved mask couldn't be loaded. It had no adjustments, so the photo looks the same, and it is dropped the next time you save a change."
              : "Some saved masks couldn't be loaded. They had no adjustments, so the photo looks the same, and they are dropped the next time you save a change."
        }
        action={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => (dirty ? setReloadOpen(true) : reload())}
          >
            Try again
          </Button>
        }
      />
    ) : null
  const alerts =
    failureAlert || lostMasksAlert ? (
      <div className="space-y-2">
        {lostMasksAlert}
        {failureAlert}
      </div>
    ) : null

  const onCategoryChange = (category: ControlGroup) => {
    setPhoneCategory(category)
    setSelectedControl(controlsIn(category)[0].key)
  }

  const maskHint = (() => {
    const selectedMask = maskTools.selected
    if (maskTools.working) return MASK_COPY.working
    if (!selectedMask) return null
    if (selectedMask.kind === 'background') return MASK_COPY.stageHintBackground
    if (maskTools.mode === 'brush') return MASK_COPY.stageHintBrush
    return `${getMaskName(present, selectedMask.id)} · tap to refine`
  })()

  const maskLayer =
    tab === 'masks' && renderer.css && !comparing ? (
      <MaskStageLayer
        css={renderer.css}
        source={sourceSize}
        geometry={present.geometry}
        points={
          maskTools.selected?.kind === 'subject'
            ? maskTools.selected.points
            : []
        }
        mode={maskTools.mode}
        canRefine={maskTools.canRefine && maskTools.hasRaster}
        disabled={!ready}
        hint={maskHint}
        busy={maskTools.working}
        brushSize={maskTools.brushSize}
        overlayVisible={maskTools.overlayVisible}
        onOverlayVisibleChange={maskTools.setOverlayVisible}
        onTap={(point) => void maskTools.tap(point)}
        onBoxSelect={maskTools.boxSelect}
        onStrokeStart={maskTools.strokeStart}
        onStrokeMove={maskTools.strokeMove}
        onStrokeEnd={maskTools.strokeEnd}
      />
    ) : null

  const body = (() => {
    if (phase === 'loading') {
      return (
        <div className="flex flex-1 items-center justify-center bg-photo-stage">
          <Loader2
            className="size-6 animate-spin text-muted-foreground"
            aria-hidden="true"
          />
          <span className="sr-only">Loading photo</span>
        </div>
      )
    }
    if (phase === 'error') {
      return (
        <div className="flex-1 p-4 md:p-6">
          <Alert
            title={
              tooLarge
                ? 'This photo is too large to edit in the browser.'
                : (loadError ?? "Couldn't load the photo.")
            }
            onRetry={tooLarge || notEditable ? undefined : reload}
          />
        </div>
      )
    }
    if (!controls) return null
    return (
      <div className="flex min-h-0 flex-1 flex-col md:grid md:grid-cols-[1fr_292px]">
        <EditorStage
          containerRef={containerRef}
          canvasRef={canvasRef}
          canvasKey={renderer.canvasKey}
          bitmap={bitmap}
          box={renderer.box}
          css={renderer.css}
          status={renderer.status}
          tab={tab}
          comparing={comparing}
          geometry={present.geometry}
          orientedSize={renderer.orientedSize}
          disabled={saving}
          announcement={announcement}
          maskLayer={maskLayer}
          masks={maskTools}
          onCropChange={onCropChange}
          onGestureStart={history.beginGesture}
          onGestureEnd={history.endGesture}
          onRetry={renderer.retry}
        />
        {isDesktop ? (
          <EditorPanel
            controls={controls}
            histogram={renderer.histogram}
            details={details}
            alerts={alerts}
          />
        ) : (
          <EditorPhoneControls
            controls={controls}
            category={phoneCategory}
            selected={
              controlsIn(phoneCategory).some((c) => c.key === selectedControl)
                ? selectedControl
                : CONTROLS_BY_KEY[controlsIn(phoneCategory)[0].key].key
            }
            onCategoryChange={onCategoryChange}
            onSelect={setSelectedControl}
            maskSelected={maskControl}
            onMaskSelect={setMaskControl}
            alerts={alerts}
          />
        )}
      </div>
    )
  })()

  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) requestCancel()
        }}
      >
        <DialogContent
          showCloseButton={false}
          aria-describedby={undefined}
          aria-busy={saving}
          onEscapeKeyDown={(event) => {
            event.preventDefault()
            if (!dialogsOpen) requestCancel()
          }}
          onInteractOutside={(event) => event.preventDefault()}
          // Radix focuses the first tabbable element on open, which is Cancel.
          // After a tap, touch browsers count that programmatic focus as
          // :focus-visible and ring Cancel as if it were pressed, one Enter
          // from discarding. Focus the dialog itself instead: it is focusable
          // (tabIndex -1) and outline-none, the title still names it, and the
          // first Tab reaches Cancel.
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            contentRef.current?.focus({ preventScroll: true })
          }}
          ref={contentRef}
          // Fills the screen, so it fades in place: `slide-in-from-bottom-0!`
          // undoes the shared dialog's rise.
          className="inset-0 flex h-dvh w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none border-0 bg-background p-[env(safe-area-inset-top,0px)_env(safe-area-inset-right,0px)_env(safe-area-inset-bottom,0px)_env(safe-area-inset-left,0px)] sm:max-w-none dark:bg-background data-[state=open]:slide-in-from-bottom-0! motion-reduce:animate-none"
        >
          <Tabs
            value={tab}
            onValueChange={(next) => setTab(next as EditorTab)}
            className="flex min-h-0 flex-1 flex-col gap-0"
          >
            <EditorTopBar
              canUndo={history.canUndo}
              canRedo={history.canRedo}
              comparing={comparing}
              saving={saving}
              saveDisabled={!ready || !canSave}
              controlsDisabled={!ready}
              onCancel={requestCancel}
              onUndo={onUndo}
              onRedo={onRedo}
              onComparingChange={setComparing}
              onSave={onSave}
            />
            {body}
          </Tabs>
        </DialogContent>
      </Dialog>

      <SavePrompt
        open={promptOpen}
        count={statusCount}
        latestStatusAt={editState?.usage.latestStatusAt ?? null}
        onKeepEditing={() => setPromptOpen(false)}
        onSave={(choice) => {
          setPromptOpen(false)
          void runSave(choice)
        }}
      />
      <ConfirmDialog
        open={discardOpen}
        title="Discard your edits?"
        cancelLabel="Keep editing"
        confirmLabel="Discard"
        destructive
        onCancel={() => setDiscardOpen(false)}
        onConfirm={() => {
          setDiscardOpen(false)
          onClose()
        }}
      />
      <ConfirmDialog
        open={reloadOpen}
        title="Discard your edits?"
        description="Reloading brings back the photo as it is now."
        cancelLabel="Keep editing"
        confirmLabel="Discard"
        destructive
        onCancel={() => setReloadOpen(false)}
        onConfirm={() => {
          setReloadOpen(false)
          reload()
        }}
      />
    </>
  )
}

export default PhotoEditorDialog
