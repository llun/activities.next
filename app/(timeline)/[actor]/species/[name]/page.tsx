import { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { FC, cache } from 'react'

import { formatCountryNames } from '@/lib/components/gallery/galleryTaxonomy'
import { MobileCompactHeader } from '@/lib/components/layout/mobile-compact-header'
import { profileName } from '@/lib/components/navigation-history/backDestination'
import { getDatabase } from '@/lib/database'
import { Database } from '@/lib/database/types'
import { getDomainDisplayName } from '@/lib/services/domains/domainDisplayName'
import { getVisitedDomainIdentity } from '@/lib/services/domains/domainIdentity'
import { getActorPageOrigin } from '@/lib/services/gallery/galleryAlbumUrls'
import {
  GalleryAudience,
  PUBLIC_GALLERY_AUDIENCE,
  isOwnerGalleryAudience
} from '@/lib/services/gallery/galleryAudience'
import {
  getGalleryLifeList,
  getGalleryMediaPage
} from '@/lib/services/gallery/galleryQueries'
import {
  findLifeListSpecies,
  getGallerySpeciesPath
} from '@/lib/services/gallery/gallerySpecies'
import { loadGalleryOwner } from '@/lib/services/gallery/loadGalleryOwner'
import { resolveGalleryAudience } from '@/lib/services/gallery/resolveGalleryAccount'
import { toSubjectHashtag } from '@/lib/services/gallery/subjectHashtags'
import { resolveOptionalSessionActor } from '@/lib/services/guards/sessionActor'
import { isPublicLocalPreviewActor } from '@/lib/services/statuses/statusPreview'
import type { Actor } from '@/lib/types/domain/actor'

import { PublicSpeciesView } from './PublicSpeciesView'
import {
  buildGallerySpeciesMetadata,
  getSpeciesTitle
} from './gallerySpeciesMetadata'

export const dynamic = 'force-dynamic'

const SHELL_PADDING = 'md:pt-8 group-data-[shell=public]/shell:md:pt-0'

// The first page of the grid; "Load more" fetches the rest.
const PAGE_SIZE = 24

// How many of the newest photos the link preview looks through for one it can
// show.
const CARD_PHOTO_CANDIDATES = 12

interface Props {
  params: Promise<{ actor: string; name: string }>
}

// A malformed escape in the path would otherwise throw a 500.
const decodeSlug = (slug: string): string | null => {
  try {
    return decodeURIComponent(slug)
  } catch {
    return null
  }
}

interface SpeciesLookup {
  owner: Actor
  audience: GalleryAudience
  isOwner: boolean
  lifeListPublic: boolean
  found: NonNullable<ReturnType<typeof findLifeListSpecies>>
}

// One scan of the owner's list per audience and request. Logged out, the
// visitor's page and its link preview read the same one, so every signed-out
// audience is `PUBLIC_GALLERY_AUDIENCE` here.
const loadLifeList = cache(
  async (
    database: Database,
    owner: Actor,
    // A `GalleryAudience` as JSON, so React `cache()` can key on it.
    audienceKey: string
  ) =>
    getGalleryLifeList({
      database,
      owner,
      audience: JSON.parse(audienceKey) as GalleryAudience
    })
)

const toAudienceKey = (audience: GalleryAudience): string =>
  JSON.stringify(
    audience.kind === 'viewer' && audience.publicOnly
      ? PUBLIC_GALLERY_AUDIENCE
      : audience
  )

const loadOwner = cache((database: Database, actor: string) =>
  loadGalleryOwner(database, actor)
)

/**
 * The species row this visitor may see, or null for a not-found page. A
 * species page exists only while the owner shows the life list on their
 * profile (the owner always sees their own), and only for a row of the life
 * list the visitor gets: the same list, counted from the same photos, as the
 * profile's Life list tab and `GET /api/v1/accounts/:id/gallery/life-list`.
 * A missing owner, a private list and a species with no photo this visitor
 * may see are the same not-found page.
 *
 * Positional arguments so React `cache()` keys on the database instance and
 * the two path strings: `generateMetadata` and `Page` share one lookup, and
 * one scan of the life list, per request.
 */
const loadSpecies = cache(
  async (
    database: Database,
    actor: string,
    name: string
  ): Promise<SpeciesLookup | null> => {
    const slug = decodeSlug(name)
    if (!slug) return null
    const owner = await loadOwner(database, actor)
    if (!owner) return null

    // A suspended actor or a disabled or unconfirmed account reads as logged
    // out, as on the profile and the life list API.
    const currentActor = await resolveOptionalSessionActor(database)
    const audience = await resolveGalleryAudience({
      database,
      owner,
      currentActor
    })
    const isOwner = isOwnerGalleryAudience(audience)
    const settings = await database.getGallerySettings({ actorId: owner.id })
    if (!isOwner && !settings.lifeListPublic) return null

    const list = await loadLifeList(database, owner, toAudienceKey(audience))
    const found = findLifeListSpecies(list, slug)
    if (!found) return null
    return {
      owner,
      audience,
      isOwner,
      lifeListPublic: settings.lifeListPublic,
      found
    }
  }
)

const loadSpeciesFromParams = async (
  database: Database,
  params: Props['params']
) => {
  const { actor, name } = await params
  return loadSpecies(database, actor, name)
}

// A species page that is not there for this visitor gets the same bare,
// unindexed tags as a missing one.
const UNAVAILABLE_SPECIES_METADATA: Metadata = {
  title: 'Species',
  robots: { index: false, follow: false }
}

// The link preview is computed for the logged-out audience only, whoever is
// asking, and only for an owner any link preview may show. A species a
// logged-out visitor cannot open has no card at all; a
// visitor who can (a follower, the owner) still gets its name in the tab.
export const generateMetadata = async ({
  params
}: Props): Promise<Metadata> => {
  const database = getDatabase()
  if (!database) return UNAVAILABLE_SPECIES_METADATA
  const { name } = await params
  const lookup = await loadSpeciesFromParams(database, params)
  if (!lookup || !isPublicLocalPreviewActor(lookup.owner)) {
    return UNAVAILABLE_SPECIES_METADATA
  }
  const { owner, lifeListPublic } = lookup
  const ownerName = profileName(owner)
  const share = lifeListPublic
    ? findLifeListSpecies(
        await loadLifeList(
          database,
          owner,
          toAudienceKey(PUBLIC_GALLERY_AUDIENCE)
        ),
        decodeSlug(name) ?? ''
      )
    : null
  if (!share) {
    return {
      ...UNAVAILABLE_SPECIES_METADATA,
      title: getSpeciesTitle(lookup.found.entry, ownerName)
    }
  }

  const { entry } = share
  const origin = getActorPageOrigin(owner)
  const path = getGallerySpeciesPath({
    handle: `@${owner.username}@${owner.domain}`,
    scientificName: entry.scientificName
  })
  // The card is named after the domain it is fetched from.
  const [identity, { items }] = await Promise.all([
    getVisitedDomainIdentity(),
    getGalleryMediaPage({
      database,
      owner,
      audience: PUBLIC_GALLERY_AUDIENCE,
      limit: CARD_PHOTO_CANDIDATES,
      subjectKey: entry.key
    })
  ])
  return buildGallerySpeciesMetadata({
    entry,
    // A moderator marked everything this account posts as sensitive.
    items: owner.sensitizedAt ? [] : items,
    ownerName,
    siteName: getDomainDisplayName(identity),
    origin,
    pageUrl: `${origin}${path ?? ''}`
  })
}

const Page: FC<Props> = async ({ params }) => {
  const database = getDatabase()
  if (!database) throw new Error('Database is not available')

  const lookup = await loadSpeciesFromParams(database, params)
  if (!lookup) return notFound()
  const { owner, audience, isOwner, lifeListPublic, found } = lookup
  const { entry, liferNumber } = found

  const initialPage = await getGalleryMediaPage({
    database,
    owner,
    audience,
    limit: PAGE_SIZE,
    subjectKey: entry.key
  })

  const handle = `@${owner.username}@${owner.domain}`
  const path = getGallerySpeciesPath({
    handle,
    scientificName: entry.scientificName
  })

  return (
    <>
      {/* Signed in, below `md` the menu button lives in this bar; logged out
          it renders nothing, and `PublicShell` has its own top bar. */}
      <MobileCompactHeader title="Species" as="p" />
      <PublicSpeciesView
        // Padded under the signed-in desktop bar, not in the public shell,
        // which has its own spacing: the shell decides, as in `loading.tsx`,
        // so a session the page reads as logged out still lines up.
        className={SHELL_PADDING}
        ownerId={owner.id}
        ownerName={profileName(owner)}
        profileHref={`/${handle}`}
        pageUrl={`${getActorPageOrigin(owner)}${path ?? ''}`}
        entry={entry}
        liferNumber={liferNumber}
        initialPage={initialPage}
        commonTag={entry.name ? toSubjectHashtag(entry.name) : null}
        where={formatCountryNames(entry.countryCodes)}
        ownerNotice={
          isOwner ? (lifeListPublic ? 'public' : 'not-public') : undefined
        }
      />
    </>
  )
}

export default Page
