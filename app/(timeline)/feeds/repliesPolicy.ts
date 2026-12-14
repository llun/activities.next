import type { ListEntity } from '@/lib/types/mastodon/list'

export type RepliesPolicy = ListEntity['replies_policy']

/**
 * The custom feed's replies setting, named once for every place that shows
 * it: `option` is the editor's choice under "Include replies from feed
 * members to", `summary` the same choice as a phrase on its own (the feed's
 * header). Never print the raw `replies_policy` value.
 */
export const REPLIES_POLICY: Record<
  RepliesPolicy,
  { option: string; summary: string }
> = {
  followed: {
    option: 'People I follow',
    summary: 'Replies to people you follow'
  },
  list: {
    option: 'Members of the feed',
    summary: 'Replies to members of the feed'
  },
  none: { option: 'No one', summary: 'No replies' }
}

export const REPLIES_POLICY_VALUES: readonly RepliesPolicy[] = [
  'followed',
  'list',
  'none'
]
