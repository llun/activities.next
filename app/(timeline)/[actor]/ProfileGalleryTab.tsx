'use client'

import {
  Bird,
  FolderOpen,
  Images,
  ListChecks,
  MapPin,
  Search,
  Settings2,
  X
} from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { FC, useEffect, useState } from 'react'

import { GalleryAlbumCard } from '@/app/(timeline)/gallery/albums/GalleryAlbumCard'
import { ALBUM_CARD_GRID_CLASSES } from '@/app/(timeline)/gallery/albums/galleryAlbumsUi'
import {
  getAccountGalleryAlbums,
  getGalleryLifeList,
  getGalleryMap,
  getGallerySubjects
} from '@/lib/client'
import { DebouncedSearchInput } from '@/lib/components/debounced-search-input'
import { GalleryLifeListTable } from '@/lib/components/gallery/GalleryLifeListTable'
import { GalleryMap } from '@/lib/components/gallery/GalleryMap'
import { GalleryPagedGrid } from '@/lib/components/gallery/GalleryPagedGrid'
import { GallerySubjectsOverview } from '@/lib/components/gallery/GallerySubjectsOverview'
import { GALLERY_CATEGORY_LABELS } from '@/lib/components/gallery/galleryCategories'
import {
  GALLERY_GRID_CONTAINER,
  GALLERY_SUBJECT_GRID_CLASSES
} from '@/lib/components/gallery/galleryGridClasses'
import { formatGalleryMapSummary } from '@/lib/components/gallery/galleryTaxonomy'
import {
  useKeepListPlace,
  useRestoredListPlace
} from '@/lib/components/posts/useListPlace'
import {
  SectionNavSelect,
  type SectionNavSelectTab
} from '@/lib/components/section-nav-select'
import { Alert } from '@/lib/components/surface/Alert'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { Button } from '@/lib/components/ui/button'
import type { GalleryAlbumListResponse } from '@/lib/services/gallery/galleryAlbumEntities'
import type {
  GalleryLifeListResponse,
  GalleryMapResponse,
  GallerySubjectGroupCategory,
  GallerySubjectsResponse,
  GallerySubview
} from '@/lib/services/gallery/galleryEntities'
import { getLifeListSpeciesPaths } from '@/lib/services/gallery/gallerySpecies'
import type { MediaSubjectCategory } from '@/lib/types/database/gallery'
import type { PublicMapProvider } from '@/lib/utils/mapProvider'
import { MAX_SEARCH_QUERY_LENGTH } from '@/lib/utils/searchQueryLimits'

interface Props {
  actorId: string
  /**
   * `@user@domain`, for links to the posts behind map points. Without it the
   * map offers no "Open photo" action.
   */
  handle?: string
  /** Which subviews this viewer may open; never empty when rendered. */
  subviews: GallerySubview[]
  isCurrentUser?: boolean
  mapProvider: PublicMapProvider
  /** The signed-in profile's id, when there is one. */
  viewerId?: string
}

/** What the tab keeps for Back: the view, not its photos. */
interface GalleryTabPlaceState {
  view: GallerySubview
  subject: { key: string; label: string } | null
  category: MediaSubjectCategory | null
  searchQuery: string
}

const SUBVIEW_TABS: Record<
  GallerySubview,
  SectionNavSelectTab<GallerySubview>
> = {
  subjects: { id: 'subjects', label: 'Subjects', icon: Bird },
  recent: { id: 'recent', label: 'Recent', icon: Images },
  albums: { id: 'albums', label: 'Albums', icon: FolderOpen },
  map: { id: 'map', label: 'Map', icon: MapPin },
  'life-list': { id: 'life-list', label: 'Life list', icon: ListChecks }
}

type Loaded<T> =
  | { state: 'loading' }
  | { state: 'error'; message: string; detail?: string }
  | { state: 'ready'; data: T }

// Loads once per mount. The panels are keyed by subview, so switching view
// remounts and refetches.
const useGalleryLoad = <T,>(load: () => Promise<T>, fallback: string) => {
  const [result, setResult] = useState<Loaded<T>>({ state: 'loading' })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let cancelled = false
    load().then(
      (data) => {
        if (!cancelled) setResult({ state: 'ready', data })
      },
      (error: unknown) => {
        if (cancelled) return
        // The title says what failed in our words. The server's own reason
        // goes underneath; a network failure is a `TypeError` whose message
        // ("Failed to fetch") means nothing to a reader, so it is dropped.
        setResult({
          state: 'error',
          message: fallback,
          detail:
            error instanceof Error &&
            !(error instanceof TypeError) &&
            error.message &&
            error.message !== fallback
              ? error.message
              : undefined
        })
      }
    )
    return () => {
      cancelled = true
    }
    // The panel is remounted for a different actor or view; Retry bumps
    // `attempt` to load it again.
  }, [attempt])
  const retry = () => {
    setResult({ state: 'loading' })
    setAttempt((count) => count + 1)
  }
  return { ...result, retry }
}

const PanelSkeleton: FC = () => (
  <div aria-busy="true" className="space-y-3">
    <span className="sr-only">Loading gallery</span>
    <div aria-hidden="true" className="skeleton h-16 w-full rounded-lg" />
    <div aria-hidden="true" className={GALLERY_GRID_CONTAINER}>
      <div className={GALLERY_SUBJECT_GRID_CLASSES}>
        {Array.from({ length: 12 }, (_, index) => (
          <div key={index} className="skeleton aspect-square rounded-none" />
        ))}
      </div>
    </div>
  </div>
)

const PanelError: FC<{
  message: string
  detail?: string
  onRetry: () => void
}> = ({ message, detail, onRetry }) => (
  <Alert title={message} onRetry={onRetry}>
    {detail}
  </Alert>
)

const FilterChip: FC<{
  label: string
  clearLabel: string
  onClear: () => void
}> = ({ label, clearLabel, onClear }) => (
  <div className="flex items-center gap-2">
    <span className="bg-muted inline-flex items-center gap-1 rounded-sm py-1 pr-1 pl-3 font-mono text-sm font-medium tabular-nums">
      {label}
      <button
        type="button"
        aria-label={clearLabel}
        className="hover:bg-background focus-visible:outline-primary rounded-full p-1 focus-visible:outline-2"
        onClick={onClear}
      >
        <X className="size-3.5" aria-hidden="true" />
      </button>
    </span>
  </div>
)

const SubjectsPanel: FC<{
  actorId: string
  onSelectSubject: (key: string, label: string) => void
  onSeeAll: (category: GallerySubjectGroupCategory) => void
  onOpenMap?: () => void
  isOwner: boolean
}> = ({ actorId, onSelectSubject, onSeeAll, onOpenMap, isOwner }) => {
  const result = useGalleryLoad<GallerySubjectsResponse>(
    () => getGallerySubjects(actorId),
    'Failed to load subjects.'
  )
  if (result.state === 'loading') return <PanelSkeleton />
  if (result.state === 'error')
    return (
      <PanelError
        message={result.message}
        detail={result.detail}
        onRetry={result.retry}
      />
    )
  return (
    <GallerySubjectsOverview
      data={result.data}
      isOwner={isOwner}
      onSelectSubject={onSelectSubject}
      onSeeAll={onSeeAll}
      onOpenMap={onOpenMap}
    />
  )
}

const LifeListPanel: FC<{
  actorId: string
  handle?: string
  onSelectSubject: (key: string, label: string) => void
}> = ({ actorId, handle, onSelectSubject }) => {
  const result = useGalleryLoad<GalleryLifeListResponse | null>(
    () => getGalleryLifeList(actorId),
    'Failed to load the life list.'
  )
  if (result.state === 'loading') return <PanelSkeleton />
  if (result.state === 'error')
    return (
      <PanelError
        message={result.message}
        detail={result.detail}
        onRetry={result.retry}
      />
    )
  if (!result.data || result.data.entries.length === 0) {
    return <EmptyState icon={ListChecks} title="No life list to show" />
  }
  const speciesPaths = handle
    ? getLifeListSpeciesPaths(result.data.entries, handle)
    : null
  return (
    <GalleryLifeListTable
      data={result.data}
      // A row with a scientific name opens its species page; the rest
      // filter the grid in place.
      getSpeciesHref={
        speciesPaths
          ? (entry) => speciesPaths.get(entry.key) ?? null
          : undefined
      }
      onSelectSubject={onSelectSubject}
    />
  )
}

// The owner's own list holds their private albums too (with a Private badge on
// the card), and a private album has no public page, so each card opens the
// owner's album page, which has the Share hint and the controls. A visitor's
// cards open the public page.
const AlbumsPanel: FC<{
  actorId: string
  handle: string
  isCurrentUser: boolean
}> = ({ actorId, handle, isCurrentUser }) => {
  const result = useGalleryLoad<GalleryAlbumListResponse>(
    () => getAccountGalleryAlbums(actorId),
    'Failed to load albums.'
  )
  if (result.state === 'loading') return <PanelSkeleton />
  if (result.state === 'error')
    return (
      <PanelError
        message={result.message}
        detail={result.detail}
        onRetry={result.retry}
      />
    )
  if (result.data.albums.length === 0) {
    return <EmptyState icon={FolderOpen} title="No albums to show" />
  }
  return (
    <ul className={ALBUM_CARD_GRID_CLASSES}>
      {result.data.albums.map((album) => (
        <li key={album.id} className="min-w-0">
          <GalleryAlbumCard
            album={album}
            href={
              isCurrentUser
                ? `/gallery/albums/${encodeURIComponent(album.id)}`
                : `/${handle}/albums/${encodeURIComponent(album.id)}`
            }
          />
        </li>
      ))}
    </ul>
  )
}

const MapPanel: FC<{
  actorId: string
  handle?: string
  mapProvider: PublicMapProvider
}> = ({ actorId, handle, mapProvider }) => {
  const router = useRouter()
  const result = useGalleryLoad<GalleryMapResponse | null>(
    () => getGalleryMap(actorId),
    'Failed to load the map.'
  )
  if (result.state === 'loading') return <PanelSkeleton />
  if (result.state === 'error')
    return (
      <PanelError
        message={result.message}
        detail={result.detail}
        onRetry={result.retry}
      />
    )
  // A private map (null) renders GalleryMap's own empty state.
  const points = result.data?.points ?? []
  // Without a handle there is no post URL to build, so the card offers no
  // "Open photo" action rather than pushing a protocol-relative `//<id>`.
  const openPost = (mediaId: string) => {
    if (!handle) return
    const point = points.find((entry) => entry.mediaId === mediaId)
    // An unposted photo (the owner's own) has no post to open.
    if (!point?.statusId) return
    router.push(`/${handle}/${encodeURIComponent(point.statusId)}`)
  }
  return (
    <div className="space-y-3">
      {points.length > 0 ? (
        <p className="text-muted-foreground text-sm">
          {formatGalleryMapSummary(points.length, result.data?.countryCount)}
        </p>
      ) : null}
      <GalleryMap
        points={points}
        mapProvider={mapProvider}
        ownerActorId={actorId}
        onSelect={handle ? openPost : undefined}
      />
    </div>
  )
}

/**
 * The profile's Gallery tab. A `SectionNavSelect` switches between the
 * subviews the viewer may open; choosing a subject (or "See all" on a
 * category) filters the grid in place with a chip to go back.
 */
export const ProfileGalleryTab: FC<Props> = ({
  actorId,
  handle,
  subviews: offeredSubviews,
  isCurrentUser = false,
  mapProvider,
  viewerId
}) => {
  // An album opens at `/<handle>/albums/<id>`, which needs the handle.
  const subviews = handle
    ? offeredSubviews
    : offeredSubviews.filter((id) => id !== 'albums')
  // Back from a photo's post opens the view it was picked in; its photos are
  // read again.
  const place = { listKey: `gallery:${actorId}`, viewerId: viewerId ?? null }
  const restored = useRestoredListPlace<GalleryTabPlaceState>(
    place.listKey,
    place.viewerId
  )
  const [view, setView] = useState<GallerySubview>(
    restored?.state.view ?? subviews[0] ?? 'subjects'
  )
  const [subject, setSubject] = useState<GalleryTabPlaceState['subject']>(
    restored?.state.subject ?? null
  )
  const [category, setCategory] = useState<MediaSubjectCategory | null>(
    restored?.state.category ?? null
  )
  // Local state, not `?q=`: the profile's tabs have no URL of their own, so a
  // search in the address bar could neither reopen this tab nor follow the
  // reader to another one.
  const [searchQuery, setSearchQuery] = useState(
    restored?.state.searchQuery ?? ''
  )
  useKeepListPlace<GalleryTabPlaceState>({
    ...place,
    getContent: () => ({
      feeds: {},
      state: { view, subject, category, searchQuery }
    })
  })

  if (subviews.length === 0) {
    return null
  }

  const tabs = subviews.map((id) => SUBVIEW_TABS[id])
  const activeView = subviews.includes(view)
    ? view
    : (subviews[0] ?? 'subjects')

  // Search narrows the photo grids only: Subjects and Recent, and a subject's
  // photos opened from any subview.
  const isSearchView = activeView === 'recent' || activeView === 'subjects'
  const updateSearchQuery = (nextQuery: string) =>
    setSearchQuery(nextQuery.trim().slice(0, MAX_SEARCH_QUERY_LENGTH))

  const changeView = (next: GallerySubview) => {
    setView(next)
    setSubject(null)
    setCategory(null)
    setSearchQuery('')
  }

  const selectSubject = (key: string, label: string) =>
    setSubject({ key, label })
  const seeAll = (next: GallerySubjectGroupCategory) => {
    if (next === 'unidentified') return
    setCategory(next)
    setSubject(null)
    setView('recent')
  }

  const showSearch = isSearchView || subject !== null

  // Not GalleryMediaFilterEmpty: nothing under gallery/filters/ may load on
  // profile pages (docs/architecture.md, gallery filter bundle confinement).
  const searchEmptyState = searchQuery ? (
    <EmptyState
      icon={Search}
      title="No matching photos"
      action={
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => updateSearchQuery('')}
        >
          Clear search
        </Button>
      }
    >
      No photos match “{searchQuery}”.
    </EmptyState>
  ) : undefined

  const renderBody = () => {
    if (subject !== null) {
      return (
        <div className="space-y-4">
          <FilterChip
            label={subject.label}
            clearLabel="Back to all subjects"
            onClear={() => {
              setSubject(null)
              // Back to a subview search does not narrow (the life list).
              if (!isSearchView) setSearchQuery('')
            }}
          />
          <GalleryPagedGrid
            key={
              searchQuery
                ? `subject:${subject.key}:q:${searchQuery}`
                : `subject:${subject.key}`
            }
            actorId={actorId}
            subject={subject.key}
            query={searchQuery ? { q: searchQuery } : undefined}
            emptyState={searchEmptyState}
          />
        </div>
      )
    }
    if (searchQuery && isSearchView) {
      return (
        <div className="space-y-4">
          {category ? (
            <FilterChip
              label={GALLERY_CATEGORY_LABELS[category]}
              clearLabel="Show all photos and videos"
              onClear={() => setCategory(null)}
            />
          ) : null}
          <GalleryPagedGrid
            key={`search:${category ?? 'all'}:${searchQuery}`}
            actorId={actorId}
            category={category ?? undefined}
            query={{ q: searchQuery }}
            emptyState={searchEmptyState}
          />
        </div>
      )
    }
    switch (activeView) {
      case 'subjects':
        return (
          <SubjectsPanel
            actorId={actorId}
            isOwner={isCurrentUser}
            onSelectSubject={selectSubject}
            onSeeAll={seeAll}
            onOpenMap={
              subviews.includes('map') ? () => changeView('map') : undefined
            }
          />
        )
      case 'recent':
        return (
          <div className="space-y-4">
            {category ? (
              <FilterChip
                label={GALLERY_CATEGORY_LABELS[category]}
                clearLabel="Show all photos and videos"
                onClear={() => setCategory(null)}
              />
            ) : null}
            <GalleryPagedGrid
              key={`recent:${category ?? 'all'}`}
              actorId={actorId}
              category={category ?? undefined}
            />
          </div>
        )
      case 'albums':
        return handle ? (
          <AlbumsPanel
            actorId={actorId}
            handle={handle}
            isCurrentUser={isCurrentUser}
          />
        ) : null
      case 'map':
        return (
          <MapPanel
            actorId={actorId}
            handle={handle}
            mapProvider={mapProvider}
          />
        )
      case 'life-list':
        return (
          <LifeListPanel
            actorId={actorId}
            handle={handle}
            onSelectSubject={selectSubject}
          />
        )
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {tabs.length > 1 ? (
          <SectionNavSelect
            label="Gallery views"
            tabs={tabs}
            active={activeView}
            onChange={changeView}
          />
        ) : (
          <span />
        )}
        {isCurrentUser ? (
          // The owner's way into the Gallery section, where the photos are
          // edited: named for that, so it never reads as a second Gallery
          // tab (and without Gear's camera icon).
          <Button variant="outline" asChild>
            <Link href="/gallery">
              <Settings2 className="size-4" aria-hidden="true" />
              Manage gallery
            </Link>
          </Button>
        ) : null}
      </div>
      {showSearch ? (
        <DebouncedSearchInput
          // A new subview starts a new search: remounting drops a draft
          // still waiting out its debounce.
          key={activeView}
          value={searchQuery}
          onSearchChange={updateSearchQuery}
          ariaLabel="Search photos"
          placeholder="Search photos"
        />
      ) : null}
      {renderBody()}
    </div>
  )
}
