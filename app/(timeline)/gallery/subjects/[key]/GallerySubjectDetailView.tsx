'use client'

import { FC } from 'react'

import { BackLink } from '@/lib/components/back-link'
import { GalleryPagedGrid } from '@/lib/components/gallery/GalleryPagedGrid'
import {
  GallerySubjectFacts,
  GallerySubjectFediverse
} from '@/lib/components/gallery/GallerySubjectSections'
import { PageHeader } from '@/lib/components/page-header'
import type {
  GalleryMediaPage,
  GallerySubjectEntry
} from '@/lib/services/gallery/galleryEntities'

interface Props {
  actorId: string
  // `count` is null when the subject is missing from the subjects summary.
  subject: Omit<GallerySubjectEntry, 'cover' | 'count'> & {
    count: number | null
  }
  initialPage: GalleryMediaPage
  /**
   * The hashtag a post gets from the common name (`CommonKingfisher`), worked
   * out on the server where the hashtag rules live. The scientific-name tag is
   * worked out here.
   */
  commonTag?: string | null
  /**
   * "Where": the subject's country names ("Costa Rica, Panama +2"), worked
   * out on the server. `Intl.DisplayNames` names some regions differently
   * across ICU versions (Türkiye or Turkey), so naming them here would let the
   * browser's text disagree with the server HTML it hydrates.
   */
  where?: string | null
}

export const GallerySubjectDetailView: FC<Props> = ({
  actorId,
  subject,
  initialPage,
  commonTag = null,
  where = null
}) => {
  const name = subject.name ?? subject.scientificName ?? 'Unnamed subject'

  return (
    <div className="space-y-6">
      <BackLink href="/gallery" accessibleName="Back to subjects" />
      <PageHeader
        title={name}
        description={
          subject.name && subject.scientificName ? (
            <span className="italic">{subject.scientificName}</span>
          ) : undefined
        }
      />

      <GallerySubjectFacts subject={subject} where={where} />

      <GalleryPagedGrid
        actorId={actorId}
        subject={subject.key}
        initialPage={initialPage}
        albumsOwnerId={actorId}
        // Every photo here is this subject: date and place say more.
        captionSubject={false}
      />

      <GallerySubjectFediverse
        name={subject.name}
        scientificName={subject.scientificName}
        commonTag={commonTag}
      />
    </div>
  )
}
