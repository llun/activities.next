import { z } from 'zod'

export const Session = z.object({
  // The row's primary key. Unlike `token`, it authenticates nothing, so it is
  // the handle that may be sent to the browser (e.g. to revoke a session).
  id: z.string(),
  token: z.string(),
  accountId: z.string(),
  actorId: z.string().nullable(),
  expireAt: z.number(),
  // The browser that signed in, written by better-auth; read only to name the
  // row on Sessions & apps.
  userAgent: z.string().nullable().default(null),

  createdAt: z.number(),
  updatedAt: z.number()
})
export type Session = z.infer<typeof Session>
