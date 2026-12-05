'use client'

import {
  FC,
  ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState
} from 'react'

import { getBlueskyLabelPreferences } from '@/lib/client'
import type { Status, StatusNote, StatusPoll } from '@/lib/types/domain/status'
import {
  type BlueskyLabelPrefs,
  BlueskyLabelPrefsSchema,
  DEFAULT_BLUESKY_LABEL_PREFS
} from '@/lib/utils/blueskyLabels'
import {
  type MediaDisplay,
  type PostModeration,
  getPostModeration
} from '@/lib/utils/postModeration'
import { getActualStatus } from '@/lib/utils/text/processStatusText'

export interface PostModerationContextValue {
  signedIn: boolean
  ownActorIds: string[]
  labelPrefs: BlueskyLabelPrefs
  mediaDisplay: MediaDisplay
  setMediaDisplay: (value: MediaDisplay) => void
}

const DEFAULT_VALUE: PostModerationContextValue = {
  signedIn: false,
  ownActorIds: [],
  labelPrefs: DEFAULT_BLUESKY_LABEL_PREFS,
  mediaDisplay: 'default',
  setMediaDisplay: () => {}
}

export const PostModerationContext =
  createContext<PostModerationContextValue>(DEFAULT_VALUE)

// The last answer this tab saw, so a reload applies the viewer's own
// preferences at once rather than Bluesky's defaults until the read returns.
const CACHE_PREFIX = 'bluesky-label-prefs:'
const cacheKey = (actorId: string, blueskyActorId: string) =>
  `${CACHE_PREFIX}${actorId}:${blueskyActorId}`

const readCachedPrefs = (
  actorId: string,
  blueskyActorId: string
): BlueskyLabelPrefs | null => {
  try {
    const cached = window.sessionStorage.getItem(
      cacheKey(actorId, blueskyActorId)
    )
    if (!cached) return null
    const parsed = BlueskyLabelPrefsSchema.safeParse(JSON.parse(cached))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** Drops every cached label preference answer, as sign-out does. */
export const clearCachedBlueskyLabelPrefs = () => {
  try {
    const keys: string[] = []
    for (let index = 0; index < window.sessionStorage.length; index++) {
      const key = window.sessionStorage.key(index)
      if (key?.startsWith(CACHE_PREFIX)) keys.push(key)
    }
    for (const key of keys) window.sessionStorage.removeItem(key)
  } catch {
    // Storage blocked: nothing to clear.
  }
}

export interface PostModerationProviderProps {
  // The signed-in actor, or null for a signed-out visitor.
  actorId: string | null
  // The viewer's linked Bluesky account's actor id, when one is linked.
  blueskyActorId?: string | null
  initialMediaDisplay?: MediaDisplay
  children: ReactNode
}

export const PostModerationProvider: FC<PostModerationProviderProps> = ({
  actorId,
  blueskyActorId,
  initialMediaDisplay = 'default',
  children
}) => {
  const [labelPrefs, setLabelPrefs] = useState(DEFAULT_BLUESKY_LABEL_PREFS)
  const [mediaDisplay, setMediaDisplay] = useState(initialMediaDisplay)

  useEffect(() => {
    setMediaDisplay(initialMediaDisplay)
  }, [actorId, initialMediaDisplay])

  useEffect(() => {
    setLabelPrefs(
      (actorId && blueskyActorId && readCachedPrefs(actorId, blueskyActorId)) ||
        DEFAULT_BLUESKY_LABEL_PREFS
    )
    if (!actorId || !blueskyActorId) return
    let active = true
    getBlueskyLabelPreferences().then((answer) => {
      if (!active) return
      // A failed read, a fallback to Bluesky's defaults, or another actor's
      // answer keeps the cached prefs rather than replacing them.
      if (!answer || answer.fallback || answer.actorId !== actorId) return
      setLabelPrefs(answer.prefs)
      try {
        window.sessionStorage.setItem(
          cacheKey(actorId, blueskyActorId),
          JSON.stringify(answer.prefs)
        )
      } catch {
        // Storage full or blocked: the next load reads Bluesky again.
      }
    })
    return () => {
      active = false
    }
  }, [actorId, blueskyActorId])

  const value = useMemo(
    () => ({
      signedIn: Boolean(actorId),
      ownActorIds: [actorId, blueskyActorId].filter((id): id is string =>
        Boolean(id)
      ),
      labelPrefs,
      mediaDisplay,
      setMediaDisplay
    }),
    [actorId, blueskyActorId, labelPrefs, mediaDisplay]
  )

  return (
    <PostModerationContext.Provider value={value}>
      {children}
    </PostModerationContext.Provider>
  )
}

export const usePostModerationContext = () => useContext(PostModerationContext)

const moderationFor = (
  status: Pick<
    StatusNote | StatusPoll,
    'actorId' | 'sensitive' | 'blueskyLabels'
  >,
  {
    signedIn,
    ownActorIds,
    labelPrefs,
    mediaDisplay
  }: PostModerationContextValue
) =>
  getPostModeration(status, {
    isOwn: ownActorIds.includes(status.actorId),
    signedIn,
    labelPrefs,
    mediaDisplay
  })

/** What the current viewer sees of a post (its covers, or that it is hidden). */
export const usePostModeration = (
  status: Pick<
    StatusNote | StatusPoll,
    'actorId' | 'sensitive' | 'blueskyLabels'
  >
): PostModeration => moderationFor(status, usePostModerationContext())

/**
 * Whether a row is hidden from the current viewer (a boost by what it boosts),
 * for lists that leave hidden posts out.
 */
export const useIsPostHidden = () => {
  const context = usePostModerationContext()
  return useCallback(
    (status: Status) => moderationFor(getActualStatus(status), context).hidden,
    [context]
  )
}
