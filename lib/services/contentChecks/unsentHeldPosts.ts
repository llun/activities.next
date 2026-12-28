import type { HeldPostState } from '@/lib/database/domains/contentCheck/types'
import type { Database } from '@/lib/database/types'

// The states the Drafts badge counts. The Drafts page also lists a post a
// moderator decided against (`upheld`) for a month, but nothing is waiting
// there and its author cannot take it off the list, so it would keep the badge
// lit. Read by the browser too: only type imports here.
const UNSENT_STATES: HeldPostState[] = ['waiting', 'held', 'released', 'failed']

export const isUnsentHeldPost = ({ state }: { state: string }): boolean =>
  (UNSENT_STATES as string[]).includes(state)

// As many as the Drafts page lists.
export const MAX_AUTHOR_HELD_POSTS = 40

/**
 * The author's posts a check is keeping back, for the Drafts badge. Their ids
 * and not their number, so that the browser counts a post it hears of twice
 * once. Only an account on a plan has its posts checked, so nobody else costs a
 * query.
 */
export const getUnsentHeldPostIds = async (
  database: Pick<Database, 'getHeldPostIds'>,
  actorId: string,
  plan: object | null
): Promise<string[]> =>
  plan
    ? database.getHeldPostIds({
        actorId,
        states: UNSENT_STATES,
        limit: MAX_AUTHOR_HELD_POSTS
      })
    : []
