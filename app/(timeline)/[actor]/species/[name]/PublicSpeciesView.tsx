'use client'

import { Check, Link2 } from 'lucide-react'
import Link from 'next/link'
import { FC } from 'react'

import { BackLink } from '@/lib/components/back-link'
import { GalleryPagedGrid } from '@/lib/components/gallery/GalleryPagedGrid'
import {
  GallerySubjectFacts,
  GallerySubjectFediverse
} from '@/lib/components/gallery/GallerySubjectSections'
import { LiferTag } from '@/lib/components/gallery/LiferTag'
import { profileBack } from '@/lib/components/navigation-history/backDestination'
import { Button } from '@/lib/components/ui/button'
import { useCopyToClipboard } from '@/lib/hooks/useCopyToClipboard'
import type {
  GalleryLifeListEntry,
  GalleryMediaPage
} from '@/lib/services/gallery/galleryEntities'
import { cn } from '@/lib/utils'

export type SpeciesOwnerNotice = 'not-public' | 'public'

interface Props {
  className?: string
  /** The life list owner's actor id, for the paging calls. */
  ownerId: string
  /** Their display name (or handle), for the Back link. */
  ownerName: string
  /** `/@user@domain`. */
  profileHref: string
  /** The page's absolute address, for Copy link. */
  pageUrl: string
  /** The life list row, as this visitor's list has it. */
  entry: GalleryLifeListEntry
  /** Null when the row is not a numbered species (see `findLifeListSpecies`). */
  liferNumber: number | null
  /** The first page of photos, as the server rendered it for this visitor. */
  initialPage: GalleryMediaPage
  /** The hashtag a post gets from the common name, from the server. */
  commonTag?: string | null
  /** "Where": the country names, from the server (see the owner's page). */
  where?: string | null
  /**
   * Only for the owner: whether visitors can open this page at all
   * (`not-public`), or can and see only what they may see (`public`).
   */
  ownerNotice?: SpeciesOwnerNotice
}

/**
 * A species on a life list as a visitor sees it: its name and number, the
 * figures from the photos the visitor may see, and those photos.
 */
export const PublicSpeciesView: FC<Props> = ({
  className,
  ownerId,
  ownerName,
  profileHref,
  pageUrl,
  entry,
  liferNumber,
  initialPage,
  commonTag = null,
  where = null,
  ownerNotice
}) => {
  const { copied, copy } = useCopyToClipboard()
  const name = entry.name ?? entry.scientificName ?? 'Unnamed subject'

  return (
    <div className={cn('space-y-6', className)}>
      <div className="flex items-center justify-between gap-3">
        <BackLink
          href={profileHref}
          prefetch={false}
          {...profileBack(ownerName)}
        />
        <Button
          variant="outline"
          size="sm"
          className="pointer-coarse:h-10"
          onClick={() => void copy(pageUrl)}
        >
          {copied ? <Check /> : <Link2 />}
          {copied ? 'Link copied' : 'Copy link'}
        </Button>
        <span role="status" className="sr-only">
          {copied ? 'Link copied.' : ''}
        </span>
      </div>

      {ownerNotice ? (
        <p
          role="note"
          className="bg-muted text-muted-foreground rounded-md border px-3 py-2 text-xs"
        >
          {ownerNotice === 'not-public'
            ? 'Your life list is not on your profile, so visitors cannot open this page and only you see it.'
            : 'Visitors see only the photos from posts they can see, so their dates, count and number can differ from yours.'}{' '}
          <Link
            href="/gallery/privacy"
            prefetch={false}
            className="text-foreground underline underline-offset-2 pointer-coarse:-my-3 pointer-coarse:inline-block pointer-coarse:py-3"
          >
            Gallery privacy
          </Link>
        </p>
      ) : null}

      <div className="space-y-1">
        <h1 className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xl font-semibold tracking-tight break-words">
          <span className="min-w-0">{name}</span>
          {liferNumber !== null ? <LiferTag number={liferNumber} /> : null}
        </h1>
        {entry.name && entry.scientificName ? (
          <p className="text-muted-foreground text-sm italic">
            {entry.scientificName}
          </p>
        ) : null}
      </div>

      <GallerySubjectFacts subject={entry} where={where} />

      <GalleryPagedGrid
        actorId={ownerId}
        subject={entry.key}
        initialPage={initialPage}
        // Every photo here is this species: date and place say more.
        captionSubject={false}
      />

      <GallerySubjectFediverse
        name={entry.name}
        scientificName={entry.scientificName}
        commonTag={commonTag}
      />
    </div>
  )
}
