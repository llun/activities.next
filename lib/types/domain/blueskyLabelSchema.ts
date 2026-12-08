import { z } from 'zod'

import type { BlueskyLabel } from '@/lib/utils/blueskyLabels'

export const BlueskyLabelSchema: z.ZodType<BlueskyLabel> = z.object({
  val: z.string(),
  src: z.enum(['moderation', 'author']),
  // Epoch ms; absent when the label does not expire.
  exp: z.number().optional()
})
