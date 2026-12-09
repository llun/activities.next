'use client'

import dynamic from 'next/dynamic'
import { useRouter } from 'next/navigation'
import { FC, useState } from 'react'

import type { StatusFitnessFileItem } from '@/lib/client'
import { getAlbumsOwnerId } from '@/lib/components/gallery/mediaAlbumsUi'
import { OwnPostMediasModal } from '@/lib/components/medias-modal/own-post-medias-modal'
import { LazyChunkBoundary } from '@/lib/components/posts/lazy-chunk-boundary'
import { InlineStatusComposer } from '@/lib/components/posts/lazy-inline-status-composer'
import { Post } from '@/lib/components/posts/post'
import { useInlineComposer } from '@/lib/components/posts/useInlineComposer'
import { useOpenStatusPath } from '@/lib/components/posts/useOpenStatusPath'
import { SectionSkeleton } from '@/lib/components/surface/SectionSkeleton'
import { SkeletonBar } from '@/lib/components/surface/Skeleton'
import type { TrainingZoneSettings } from '@/lib/fitness/trainingZones'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type { Attachment } from '@/lib/types/domain/attachment'
import type { Status, StatusNote } from '@/lib/types/domain/status'
import { StatusType, getOriginalStatus } from '@/lib/types/domain/statusHelpers'
import type { Tag } from '@/lib/types/domain/tag'
import { getStatusDetailPathClient } from '@/lib/utils/getStatusDetailPathClient'
import type { PublicMapProvider } from '@/lib/utils/mapProvider'

import { StatusLikes } from './StatusLikes'

// Only fitness posts render this (large) detail view. SSR stays on because it is
// the primary content there; other status pages never download it. The
// fallback only shows on a client-side navigation: the title block and the map.
const FitnessStatusDetail = dynamic(
  () =>
    import('./FitnessStatusDetail').then(
      (module) => module.FitnessStatusDetail
    ),
  {
    loading: () => (
      <div className="space-y-4">
        <SectionSkeleton sections={[]} />
        <SkeletonBar className="aspect-video h-auto w-full rounded-md" />
      </div>
    )
  }
)

interface Props {
  host: string
  /** Which map backend renders the fitness activity map. */
  mapProvider: PublicMapProvider
  currentTime: number
  currentActor?: ActorProfile | null
  status: Status
  variant?: 'detail' | 'comment'
  isMediaUploadEnabled?: boolean
  // Replies passed through to the fitness activity detail, which renders them
  // in its Comments section instead of the standalone reply list below.
  replies?: Status[]
  // The conversation above the activity, rendered over it the way the post
  // page renders a post's ancestors.
  ancestors?: Status[]
  hasMoreAncestors?: boolean
  hasMoreDescendants?: boolean
  fitnessFiles?: StatusFitnessFileItem[]
  /** The status's own page, for the owner's Compare links. */
  statusPath?: string | null
  /** Owner only: per fitness file, the power durations that are all-time bests. */
  personalRecordDurations?: Record<string, number[]>
  /** The fitness author's zone inputs, for the activity's zone charts. */
  trainingZones?: TrainingZoneSettings | null
}

export const StatusBox: FC<Props> = ({
  host,
  mapProvider,
  currentTime,
  currentActor,
  status,
  variant = 'comment',
  isMediaUploadEnabled,
  replies,
  ancestors,
  hasMoreAncestors,
  hasMoreDescendants,
  fitnessFiles,
  personalRecordDurations,
  statusPath,
  trainingZones
}) => {
  const router = useRouter()
  const openStatusPath = useOpenStatusPath()
  const [modalMedias, setModalMedias] = useState<{
    medias: Attachment[]
    tags?: Tag[]
    initialSelection: number
  } | null>(null)
  // Reply/quote/edit share the same inline composer used by every feed so the
  // status detail page offers the identical action set.
  const composer = useInlineComposer(Boolean(currentActor))
  const actualStatus =
    status.type === StatusType.enum.Announce
      ? getOriginalStatus(status)
      : status
  const shouldRenderFitnessDetail =
    variant === 'detail' &&
    actualStatus.type === StatusType.enum.Note &&
    actualStatus.fitness?.processingStatus === 'completed'

  if (shouldRenderFitnessDetail) {
    return (
      <>
        <LazyChunkBoundary>
          <FitnessStatusDetail
            host={host}
            mapProvider={mapProvider}
            currentTime={currentTime}
            currentActor={currentActor}
            status={actualStatus as StatusNote}
            replies={replies}
            ancestors={ancestors}
            hasMoreAncestors={hasMoreAncestors}
            hasMoreDescendants={hasMoreDescendants}
            isMediaUploadEnabled={isMediaUploadEnabled}
            initialFitnessFiles={fitnessFiles}
            personalRecordDurations={personalRecordDurations}
            statusPath={statusPath}
            trainingZones={trainingZones}
            onShowAttachment={(allMedias, index) => {
              setModalMedias({
                medias: allMedias,
                tags: actualStatus.tags,
                initialSelection: index
              })
            }}
          />
        </LazyChunkBoundary>
        <OwnPostMediasModal
          medias={modalMedias?.medias ?? null}
          tags={modalMedias?.tags ?? null}
          initialSelection={modalMedias?.initialSelection ?? 0}
          ownerName={actualStatus.actor?.name || actualStatus.actor?.username}
          albumsOwnerId={getAlbumsOwnerId(currentActor, actualStatus)}
          onAltTextSaved={() => router.refresh()}
          onClosed={() => setModalMedias(null)}
        />
      </>
    )
  }

  const openStatus = (statusToOpen: Status) => {
    void (async () => {
      const detailPath = await getStatusDetailPathClient(statusToOpen)
      if (detailPath) openStatusPath(detailPath)
    })()
  }

  // Authoring actions only apply to the primary (detail) post and a signed-in
  // viewer; comment rows stay read-only.
  const canCompose = variant === 'detail' && Boolean(currentActor)

  return (
    <>
      <article className="p-4 transition-colors">
        <Post
          host={host}
          currentActor={currentActor ?? undefined}
          currentTime={currentTime}
          status={status}
          focused={variant === 'detail'}
          showActions={variant === 'detail'}
          editable={canCompose && currentActor?.id === actualStatus.actorId}
          collapsible={variant === 'comment'}
          onReply={
            canCompose
              ? (target) => composer.openReply(target, status.id)
              : undefined
          }
          onEdit={
            canCompose
              ? (target) => composer.openEdit(target, status.id)
              : undefined
          }
          onQuote={
            canCompose
              ? (target) => composer.openQuote(target, status.id)
              : undefined
          }
          onOpenStatus={variant === 'comment' ? openStatus : undefined}
          onShowAttachment={(allMedias, index) => {
            setModalMedias({
              medias: allMedias,
              tags: actualStatus.tags,
              initialSelection: index
            })
          }}
        />
        {variant === 'detail' && currentActor && (
          <StatusLikes
            statusId={actualStatus.id}
            totalLikes={actualStatus.totalLikes}
          />
        )}
        {composer.active?.anchorId === status.id && currentActor ? (
          <InlineStatusComposer
            key={`${composer.active.mode}-${composer.active.anchorId}`}
            host={host}
            profile={currentActor}
            mode={composer.active.mode}
            status={composer.active.status}
            isMediaUploadEnabled={isMediaUploadEnabled}
            onCancel={composer.close}
            onCreated={() => router.refresh()}
            onUpdated={() => router.refresh()}
          />
        ) : null}
      </article>
      <OwnPostMediasModal
        medias={modalMedias?.medias ?? null}
        tags={modalMedias?.tags ?? null}
        initialSelection={modalMedias?.initialSelection ?? 0}
        ownerName={actualStatus.actor?.name || actualStatus.actor?.username}
        albumsOwnerId={getAlbumsOwnerId(currentActor, actualStatus)}
        onAltTextSaved={() => router.refresh()}
        onClosed={() => setModalMedias(null)}
      />
    </>
  )
}
