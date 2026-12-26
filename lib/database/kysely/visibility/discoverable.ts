import type { Db } from '@/lib/database/kysely'
import { jsonFlagIsNotFalse } from '@/lib/database/kysely/dialect'

// Whether an actor is discoverable in public listings (directory and follow
// suggestions): anything other than an explicit `discoverable: false` in
// `settings` counts as discoverable, matching web Explore and Account defaults.
export const isActorDiscoverable = (db: Db, alias = 'actors') =>
  jsonFlagIsNotFalse(db, `${alias}.settings`, 'discoverable')
