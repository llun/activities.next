import type { StatusNote, StatusPoll } from '@/lib/types/domain/status'

// How the post buttons and the client calls below tell the lists kept for Back
// (`lib/components/posts/listPlaces.ts`) what changed. Apart from it, and this
// small, because every page with a post loads it: without a list that keeps
// its place, there is nobody to tell.

/** The post after the change; null when it is gone. */
export type StatusPatch =
  ((target: StatusNote | StatusPoll) => StatusNote | StatusPoll) | null

interface ListPlacesHandler {
  update: (statusId: string, patch: StatusPatch) => void
  forget: () => void
}

let handler: ListPlacesHandler | undefined

export const connectListPlaces = (next: ListPlacesHandler) => {
  handler = next
}

/**
 * Applies a change the viewer just made to a post (a like, an edit, a
 * deletion) to every kept list, so none brings the old post back.
 */
export const updateListPlaces = (statusId: string, patch: StatusPatch) =>
  handler?.update(statusId, patch)

/**
 * Drops every kept list. For a change to what the viewer may or wants to see
 * (an unfollow, a block, a mute, a filter, a custom feed's members, who can read a
 * post) or to who is looking (a profile switch, a sign-out): the lists are read
 * from the server again, and one on screen is not kept when it is left.
 */
export const forgetListPlaces = () => handler?.forget()
