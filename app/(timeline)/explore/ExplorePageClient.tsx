'use client'

import { Compass, Users } from 'lucide-react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useState } from 'react'

import {
  type FollowStatusType,
  getPeopleToFollow,
  getRelationships,
  getTrendingLinks,
  getTrendingStatuses,
  getTrendingTags
} from '@/lib/client'
import { AccountRow } from '@/lib/components/account-row/AccountRow'
import { PageHeader } from '@/lib/components/page-header'
import { PostListSkeleton } from '@/lib/components/posts/PostListSkeleton'
import { Posts } from '@/lib/components/posts/posts'
import { RefreshButton } from '@/lib/components/refresh-button'
import { Alert } from '@/lib/components/surface/Alert'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { Frame } from '@/lib/components/surface/Frame'
import { FramedList, FramedListItem } from '@/lib/components/surface/FramedList'
import { SegmentedControl } from '@/lib/components/surface/SegmentedControl'
import { SkeletonBar } from '@/lib/components/surface/Skeleton'
import { TrendLinkCard } from '@/lib/components/trends/trend-link-card'
import { TrendTagRow } from '@/lib/components/trends/trend-tag-row'
import { Button } from '@/lib/components/ui/button'
import { PostLineLimit } from '@/lib/types/database/rows'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type { Status } from '@/lib/types/domain/status'
import type { Account } from '@/lib/types/mastodon/account'
import type { Relationship } from '@/lib/types/mastodon/account/relationship'
import type { PreviewCard } from '@/lib/types/mastodon/previewCard'
import type { Tag } from '@/lib/types/mastodon/tag'

type ExploreTab = 'tags' | 'posts' | 'news' | 'people'

interface ExplorePageClientProps {
  host: string
  currentActor: ActorProfile
  // Every actor of the viewer's account (the current one included), none of
  // which People suggests.
  ownActorIds?: string[]
  currentTime: number
  isMediaUploadEnabled: boolean
  postLineLimit?: PostLineLimit
}

const EXPLORE_LIMIT = 20
// People asks for twice the rows it shows, so leaving out accounts the viewer
// already follows still fills the list; 40 is one relationships request.
const PEOPLE_CANDIDATES = EXPLORE_LIMIT * 2

const tabs: { value: ExploreTab; label: string }[] = [
  { value: 'tags', label: 'Hashtags' },
  { value: 'posts', label: 'Posts' },
  { value: 'news', label: 'News' },
  { value: 'people', label: 'People' }
]

const getExploreTab = (value: string | null): ExploreTab =>
  value === 'posts' || value === 'news' || value === 'people' ? value : 'tags'

// Whether People may offer this account to follow.
const isSuggestable = (relationship?: Relationship) =>
  !relationship ||
  !(
    relationship.following ||
    relationship.requested ||
    relationship.muting ||
    relationship.blocking ||
    relationship.blocked_by
  )

// Tag-shaped rows (a name over a "people" line, and a sparkline) in a frame,
// for the Hashtags and News tabs; the Posts tab draws `PostListSkeleton`.
const TrendRowsSkeleton = ({ count = 4 }: { count?: number }) => (
  <Frame divided>
    {Array.from({ length: count }).map((_, index) => (
      <div
        key={index}
        className="flex items-center justify-between gap-4 px-4 py-3"
      >
        <div className="min-w-0 space-y-2">
          <SkeletonBar className="h-4 w-32" />
          <SkeletonBar className="h-3 w-48 max-w-full" />
        </div>
        <SkeletonBar className="h-6 w-14 shrink-0" />
      </div>
    ))}
  </Frame>
)

type LoadStatus = 'idle' | 'loading' | 'loaded' | 'error'

interface ListState<T> {
  status: LoadStatus
  items: T[]
}

const initialState = <T,>(): ListState<T> => ({ status: 'idle', items: [] })

// The /explore page body — a segmented control over three trend lists
// (hashtags, posts, news) and People, who to follow (suggestions, then this
// server's recently active accounts). Each list is fetched lazily the first
// time its tab is shown and cached for the rest of the session; Refresh in the
// header fetches the open one again.
export const ExplorePageClient = ({
  host,
  currentActor,
  ownActorIds,
  currentTime,
  isMediaUploadEnabled,
  postLineLimit
}: ExplorePageClientProps) => {
  const router = useRouter()
  const searchParams = useSearchParams()
  const tab = getExploreTab(searchParams.get('tab'))

  const [tagsState, setTagsState] = useState<ListState<Tag>>(initialState)
  const [postsState, setPostsState] = useState<ListState<Status>>(initialState)
  const [linksState, setLinksState] =
    useState<ListState<PreviewCard>>(initialState)
  const [peopleState, setPeopleState] =
    useState<ListState<Account>>(initialState)
  // The viewer's relationship with each person listed, so each row's Follow
  // starts in the right state; a row without one shows no Follow.
  const [relationships, setRelationships] = useState<Map<string, Relationship>>(
    () => new Map()
  )

  const loadTags = useCallback(() => {
    setTagsState({ status: 'loading', items: [] })
    getTrendingTags(EXPLORE_LIMIT)
      .then((items) => setTagsState({ status: 'loaded', items }))
      .catch(() => setTagsState({ status: 'error', items: [] }))
  }, [])

  const loadPosts = useCallback(() => {
    setPostsState({ status: 'loading', items: [] })
    getTrendingStatuses(EXPLORE_LIMIT)
      .then((items) => setPostsState({ status: 'loaded', items }))
      .catch(() => setPostsState({ status: 'error', items: [] }))
  }, [])

  const loadLinks = useCallback(() => {
    setLinksState({ status: 'loading', items: [] })
    getTrendingLinks(EXPLORE_LIMIT)
      .then((items) => setLinksState({ status: 'loaded', items }))
      .catch(() => setLinksState({ status: 'error', items: [] }))
  }, [])

  const viewerId = currentActor.id
  const ownActorKey = [...new Set([viewerId, ...(ownActorIds ?? [])])].join(
    '\n'
  )
  const loadPeople = useCallback(() => {
    setPeopleState({ status: 'loading', items: [] })
    getPeopleToFollow(PEOPLE_CANDIDATES, ownActorKey.split('\n'))
      .then(async (items) => {
        const loaded =
          items.length > 0
            ? await getRelationships({
                targetActorIds: items.map((item) => item.id)
              }).catch(() => null)
            : null
        if (loaded) {
          setRelationships((previous) => new Map([...previous, ...loaded]))
        }
        // Nobody the viewer already follows or asked to follow, muted, or
        // blocks either way. Without relationships the list shows as it came,
        // each row with no Follow.
        const listed = loaded
          ? items.filter((item) => isSuggestable(loaded.get(item.id)))
          : items
        setPeopleState({
          status: 'loaded',
          items: listed.slice(0, EXPLORE_LIMIT)
        })
      })
      .catch(() => setPeopleState({ status: 'error', items: [] }))
  }, [ownActorKey])

  // A follow made on a row survives the list remounting (another tab and
  // back), as on Search.
  const onFollowChange = useCallback(
    (accountId: string, status: FollowStatusType) =>
      setRelationships((previous) => {
        const known = previous.get(accountId)
        if (!known) return previous
        const next = new Map(previous)
        next.set(accountId, {
          ...known,
          following: status === 'following',
          requested: status === 'requested'
        })
        return next
      }),
    []
  )

  // Fetch the active tab once, lazily. The loaders are stable (memoized with
  // empty deps), so depending on them keeps the effect honest without re-running
  // on every render.
  useEffect(() => {
    if (tab === 'tags' && tagsState.status === 'idle') {
      loadTags()
    }
    if (tab === 'posts' && postsState.status === 'idle') {
      loadPosts()
    }
    if (tab === 'news' && linksState.status === 'idle') {
      loadLinks()
    }
    if (tab === 'people' && peopleState.status === 'idle') {
      loadPeople()
    }
  }, [
    tab,
    tagsState.status,
    postsState.status,
    linksState.status,
    peopleState.status,
    loadTags,
    loadPosts,
    loadLinks,
    loadPeople
  ])

  const onTabChange = (value: string) => {
    const nextTab = getExploreTab(value)
    const params = new URLSearchParams(searchParams.toString())
    if (nextTab === 'tags') {
      params.delete('tab')
    } else {
      params.set('tab', nextTab)
    }
    const query = params.toString()
    // Keep the reader's scroll position when flipping tabs.
    router.replace(query ? `/explore?${query}` : '/explore', { scroll: false })
  }

  const activeState: ListState<unknown> =
    tab === 'tags'
      ? tagsState
      : tab === 'posts'
        ? postsState
        : tab === 'people'
          ? peopleState
          : linksState
  const reloadActiveTab =
    tab === 'tags'
      ? loadTags
      : tab === 'posts'
        ? loadPosts
        : tab === 'people'
          ? loadPeople
          : loadLinks
  const isActiveTabLoading =
    activeState.status === 'loading' || activeState.status === 'idle'

  const handlePostUpdated = useCallback(
    (updated: Status) =>
      setPostsState((previous) => ({
        ...previous,
        items: previous.items.map((item) =>
          item.id === updated.id ? updated : item
        )
      })),
    []
  )

  const renderBody = () => {
    if (activeState.status === 'loading' || activeState.status === 'idle') {
      return (
        <div role="status">
          <span className="sr-only">
            {tab === 'posts'
              ? 'Loading posts'
              : tab === 'people'
                ? 'Loading people'
                : 'Loading trends'}
          </span>
          {tab === 'posts' ? (
            <PostListSkeleton />
          ) : (
            <TrendRowsSkeleton count={4} />
          )}
        </div>
      )
    }
    if (activeState.status === 'error') {
      // The loader flips the tab back to 'loading' immediately, so the Retry
      // button unmounts on click — no separate in-flight guard is needed.
      return (
        <Alert
          title={
            tab === 'people'
              ? "Couldn't load people right now"
              : "Couldn't load trends right now"
          }
          onRetry={reloadActiveTab}
        >
          Try again in a moment.
        </Alert>
      )
    }
    if (tab === 'people') {
      if (peopleState.items.length === 0) {
        return (
          <EmptyState
            icon={Users}
            title="No one to suggest yet"
            action={
              <Button asChild variant="outline">
                <Link href="/search?type=accounts">Search for people</Link>
              </Button>
            }
          >
            Search by name or handle to find someone on any server.
          </EmptyState>
        )
      }
      return (
        <FramedList aria-label="People to follow">
          {peopleState.items.map((account) => (
            <AccountRow
              key={account.id}
              account={account}
              host={host}
              relationship={relationships.get(account.id)}
              onFollowChange={onFollowChange}
            />
          ))}
        </FramedList>
      )
    }
    if (tab === 'tags') {
      if (tagsState.items.length === 0) {
        return (
          <EmptyState icon={Compass} title="Nothing is trending right now">
            Trends appear once enough people use a hashtag in the same few days.
          </EmptyState>
        )
      }
      return (
        <FramedList aria-label="Trending hashtags">
          {tagsState.items.map((item) => (
            <FramedListItem key={item.name} className="p-0">
              <TrendTagRow tag={item} />
            </FramedListItem>
          ))}
        </FramedList>
      )
    }
    if (tab === 'posts') {
      if (postsState.items.length === 0) {
        return (
          <EmptyState icon={Compass} title="No posts are trending right now">
            Posts trend as people reply, repost, and like them.
          </EmptyState>
        )
      }
      return (
        <Posts
          host={host}
          currentTime={currentTime}
          statuses={postsState.items}
          currentActor={currentActor}
          showActions
          isMediaUploadEnabled={isMediaUploadEnabled}
          postLineLimit={postLineLimit}
          // A reply or quote composed here posts to the server and the shared
          // composer closes itself; /explore just doesn't fold the new status
          // into this trends list, so no onStatusCreated is needed. Edits do
          // reflect in place.
          onPostUpdated={handlePostUpdated}
        />
      )
    }
    if (linksState.items.length === 0) {
      return (
        <EmptyState icon={Compass} title="No trending links right now">
          Links start trending once enough people share the same article in a
          few days.
        </EmptyState>
      )
    }
    return (
      <FramedList aria-label="Trending links">
        {linksState.items.map((item) => (
          <FramedListItem key={item.url} className="p-0">
            <TrendLinkCard link={item} />
          </FramedListItem>
        ))}
      </FramedList>
    )
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Explore"
        description="What's gaining traction across the fediverse right now, and people to follow."
        actionsInMobileBar
        actions={
          <RefreshButton
            onRefresh={reloadActiveTab}
            refreshing={isActiveTabLoading}
            accessibleName="Refresh explore"
          />
        }
      />

      <SegmentedControl
        aria-label="Explore sections"
        items={tabs}
        value={tab}
        onValueChange={onTabChange}
        className="sm:w-fit"
      />

      {renderBody()}
    </div>
  )
}
