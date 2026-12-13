// A like or unlike that just succeeded, announced on the window so a part of
// the page the like button cannot reach (the likes line under a post on its
// own page, rendered by the server beside the thread) can follow it.

const LIKE_CHANGED_EVENT = 'activities:like-changed'

export interface LikeChangedDetail {
  statusId: string
  isLiked: boolean
}

export const announceLikeChanged = (detail: LikeChangedDetail) => {
  if (typeof window === 'undefined') return
  window.dispatchEvent(
    new CustomEvent<LikeChangedDetail>(LIKE_CHANGED_EVENT, { detail })
  )
}

/** Calls `listener` for each like change; returns the unsubscribe. */
export const onLikeChanged = (
  listener: (detail: LikeChangedDetail) => void
): (() => void) => {
  const handle = (event: Event) =>
    listener((event as CustomEvent<LikeChangedDetail>).detail)
  window.addEventListener(LIKE_CHANGED_EVENT, handle)
  return () => window.removeEventListener(LIKE_CHANGED_EVENT, handle)
}
