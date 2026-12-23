import type { HeldPost } from '@/lib/types/mastodon/heldPost'

import { throwApiError } from './http'

export const appealHeldPost = async (
  id: string,
  text: string
): Promise<HeldPost> => {
  const response = await fetch(`/api/v1/held_posts/${id}/appeal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text })
  })
  if (!response.ok) await throwApiError(response, 'Failed to send the note')
  return (await response.json()) as HeldPost
}

/** A post that is gone already counts as deleted. */
export const deleteHeldPost = async (id: string): Promise<void> => {
  const response = await fetch(`/api/v1/held_posts/${id}`, { method: 'DELETE' })
  if (!response.ok && response.status !== 404) {
    await throwApiError(response, 'Failed to delete the post')
  }
}

const decide =
  (decision: 'release' | 'uphold') =>
  async (id: string): Promise<HeldPost> => {
    const response = await fetch(`/api/v1/admin/held_posts/${id}/${decision}`, {
      method: 'POST',
      credentials: 'include'
    })
    if (!response.ok) {
      await throwApiError(response, 'Failed to decide on the post')
    }
    return (await response.json()) as HeldPost
  }

/** Moderators only: the post goes out. */
export const releaseHeldPost = decide('release')
/** Moderators only: the post stays back. */
export const upholdHeldPost = decide('uphold')
