import { z } from 'zod'

import { MediaAttachment } from '@/lib/types/mastodon/mediaAttachment'

/** Activities.next extension: a post kept back because of a content check. */
export const HeldPost = z.object({
  id: z.string(),
  state: z.enum([
    'waiting',
    'held',
    'released',
    'published',
    'failed',
    'upheld'
  ]),
  reasons: z.string().array(),
  // The state in the words its author reads.
  message: z.string(),
  created_at: z.string(),
  text: z.string(),
  spoiler_text: z.string(),
  visibility: z.enum(['public', 'unlisted', 'private', 'direct']).nullable(),
  sensitive: z.boolean(),
  poll_options: z.string().array(),
  media_attachments: MediaAttachment.array(),
  // The post it became.
  status_id: z.string().nullable(),
  appeal: z.object({ text: z.string(), created_at: z.string() }).nullable(),
  // What its author can still do with it.
  can_appeal: z.boolean(),
  can_delete: z.boolean()
})
export type HeldPost = z.infer<typeof HeldPost>
