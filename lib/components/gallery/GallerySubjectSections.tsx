'use client'

import { Clock, ExternalLink, Images, MapPin, Sparkles } from 'lucide-react'
import Link from 'next/link'
import { FC } from 'react'

import {
  GALLERY_CATEGORY_ICONS,
  GALLERY_CATEGORY_SINGULAR,
  formatGalleryDate
} from '@/lib/components/gallery/galleryCategories'
import {
  formatTaxonPath,
  getGbifSpeciesHref,
  getHashtagHref,
  toScientificHashtag
} from '@/lib/components/gallery/galleryTaxonomy'
import { StatCell } from '@/lib/components/surface/StatCell'
import { StatStrip } from '@/lib/components/surface/StatStrip'
import type { GallerySubjectEntry } from '@/lib/services/gallery/galleryEntities'
import { cn } from '@/lib/utils'

// The parts of a subject's page that the owner's subject page and a public
// species page share. Each renders as siblings of the page's other blocks, so
// the page's own vertical rhythm spaces them (the category and taxon lines
// pull up under the heading with `-mt-4`, in a `space-y-6` page).

// Under a coarse pointer a text link grows to a 44px row without moving the
// text, as the album page's note link does. It reaches 12px above and below
// its line, so links that wrap onto two rows need a 24px gap between them for
// one's area never to cover the other's; plain text needs only 12px.
const COARSE_TARGET =
  'pointer-coarse:-my-3 pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center'

export type GallerySubjectFactsSubject = Pick<
  GallerySubjectEntry,
  | 'category'
  | 'taxonKey'
  | 'taxonPath'
  | 'scientificName'
  | 'firstSeenAt'
  | 'lastSeenAt'
> & {
  // Null when the subject is missing from the subjects summary.
  count: number | null
}

interface FactsProps {
  subject: GallerySubjectFactsSubject
  /** "Where": the country names, worked out on the server (see the pages). */
  where?: string | null
}

/** The category, the taxon line (path, hashtag, GBIF) and the figures. */
export const GallerySubjectFacts: FC<FactsProps> = ({
  subject,
  where = null
}) => {
  const taxonPath = formatTaxonPath(subject.taxonPath)
  const gbifHref = getGbifSpeciesHref(subject.taxonKey)
  const scientificTag = toScientificHashtag(subject.scientificName)
  const CategoryIcon = subject.category
    ? GALLERY_CATEGORY_ICONS[subject.category]
    : null

  return (
    <>
      {subject.category ? (
        <p className="text-muted-foreground -mt-4 flex items-center gap-1.5 text-sm font-medium">
          {CategoryIcon ? (
            <CategoryIcon className="size-4" aria-hidden="true" />
          ) : null}
          {GALLERY_CATEGORY_SINGULAR[subject.category]}
        </p>
      ) : null}

      {taxonPath || gbifHref || scientificTag ? (
        <div className="text-muted-foreground -mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm pointer-coarse:gap-y-3">
          {taxonPath ? <span>{taxonPath}</span> : null}
          {scientificTag || gbifHref ? (
            <span className="inline-flex flex-wrap items-center gap-x-4 gap-y-1 pointer-coarse:gap-y-6">
              {scientificTag ? (
                <Link
                  href={getHashtagHref(scientificTag)}
                  prefetch={false}
                  className={cn(
                    'text-primary-text font-medium hover:underline',
                    COARSE_TARGET
                  )}
                >
                  View #{scientificTag}
                </Link>
              ) : null}
              {gbifHref ? (
                <a
                  href={gbifHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={cn(
                    'text-primary-text inline-flex items-center gap-1 font-medium hover:underline',
                    COARSE_TARGET
                  )}
                >
                  GBIF
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              ) : null}
            </span>
          ) : null}
        </div>
      ) : null}

      <StatStrip variant="summary" columns={where ? 4 : 3}>
        <StatCell
          label="First seen"
          icon={Sparkles}
          value={formatGalleryDate(subject.firstSeenAt) || null}
        />
        <StatCell
          label="Last seen"
          icon={Clock}
          value={formatGalleryDate(subject.lastSeenAt) || null}
        />
        <StatCell
          label="Photos"
          icon={Images}
          value={subject.count?.toLocaleString('en-US') ?? null}
        />
        {where ? <StatCell label="Where" icon={MapPin} value={where} /> : null}
      </StatStrip>
    </>
  )
}

interface FediverseProps {
  name: string | null
  scientificName: string | null
  /** The hashtag a post gets from the common name (see the pages). */
  commonTag?: string | null
}

/** "More posts about <name> on the fediverse": the subject's hashtags. */
export const GallerySubjectFediverse: FC<FediverseProps> = ({
  name,
  scientificName,
  commonTag = null
}) => {
  const scientificTag = toScientificHashtag(scientificName)
  const browseTag = scientificTag ?? commonTag
  const tagLabel = [scientificTag, commonTag]
    .filter(
      (tag, index, all): tag is string => !!tag && all.indexOf(tag) === index
    )
    .map((tag) => `#${tag}`)
  if (!browseTag) return null
  return (
    <>
      <section
        aria-labelledby="subject-fediverse-heading"
        className="space-y-2 rounded-lg border bg-background p-4"
      >
        <h2 id="subject-fediverse-heading" className="font-semibold">
          {/* No plural is built from a name: "Finchs", "Foxs" and
              "Basss" all read wrong, and a scientific name never takes one. */}
          {name ? (
            <>More posts about {name} on the fediverse</>
          ) : scientificName ? (
            <>
              More posts about <span className="italic">{scientificName}</span>{' '}
              on the fediverse
            </>
          ) : (
            <>More posts on the fediverse</>
          )}
        </h2>
        <p className="text-muted-foreground text-sm">
          Posts tagged {tagLabel.join(' or ')}.
        </p>
        <Link
          href={getHashtagHref(browseTag)}
          prefetch={false}
          className={cn(
            'text-primary-text inline-block text-sm font-medium hover:underline',
            COARSE_TARGET
          )}
        >
          Browse posts
        </Link>
      </section>
    </>
  )
}
