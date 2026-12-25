// ActivityPub Actor types
import { z } from 'zod'

import { Emoji, HashTag, Image, PropertyValue } from './objects'

const ActorImage = z.union([Image, Image.array()])
const ActorCollectionReference = z.union([z.string().url(), z.looseObject({})])
const ActorUrl = z.union([z.string(), z.looseObject({})])
const ActorTag = z.union([Emoji, HashTag, z.looseObject({})])
const ActorAttachment = z.union([PropertyValue, z.looseObject({})])

const ActorPublicKey = z.object({
  id: z.string(),
  owner: z.string(),
  publicKeyPem: z.string()
})

// Picks the key an array-valued `publicKey` is read as: among the entries that
// are an RSA-style key object (a Multikey or other shape is ignored), the
// `#main-key` one Mastodon publishes, else the first. Returns `undefined` for
// an empty or all-invalid array, which the piped schema then rejects.
export const selectDefaultActorPublicKey = (entries: unknown[]) => {
  const keys = entries.flatMap((entry) => {
    const parsed = ActorPublicKey.safeParse(entry)
    return parsed.success ? [parsed.data] : []
  })
  return keys.find((key) => key.id.endsWith('#main-key')) ?? keys[0]
}

// APActor - ActivityPub Actor (Person, Service, etc.)
// Prefixed with "AP" to distinguish from domain Actor type
export const APActor = z.object({
  id: z.string(),
  type: z.union([
    z.literal('Person'),
    z.literal('Service'),
    z.literal('Application'),
    z.literal('Group'),
    z.literal('Organization')
  ]),
  following: z.string().url().optional(),
  followers: z.string().url().optional(),
  inbox: z.string().url(),
  outbox: z.string().url(),
  featured: ActorCollectionReference.optional().catch(undefined),
  featuredTags: ActorCollectionReference.optional().catch(undefined),
  preferredUsername: z.string(),
  // FEP-2c59: the actor's `user@domain` handle, for an actor whose handle
  // lives on another domain than its id. A hint for `confirmActorHandle`,
  // which asks that domain before believing it; a malformed value is dropped
  // rather than failing the whole actor.
  webfinger: z.string().optional().catch(undefined),
  name: z.string().optional(),
  summary: z.string().nullish(),
  url: z.union([ActorUrl, ActorUrl.array()]).optional(),
  published: z.string().nullish(),
  manuallyApprovesFollowers: z.boolean().optional().catch(undefined),
  discoverable: z.boolean().optional().catch(undefined),
  indexable: z.boolean().optional().catch(undefined),
  // Mastodon 4.4+: domains allowed to credit this actor as an author.
  // A single domain can compact to a bare string, and a peer can send junk:
  // accept a string or strings, keep the strings, and never reject the actor.
  attributionDomains: z
    .union([z.string(), z.array(z.unknown())])
    .transform((value) =>
      (Array.isArray(value) ? value : [value]).filter(
        (item): item is string => typeof item === 'string'
      )
    )
    .optional()
    .catch(undefined),
  memorial: z.boolean().optional().catch(undefined),
  suspended: z.boolean().optional().catch(undefined),
  devices: z.string().url().optional().catch(undefined),
  // `alsoKnownAs` is a set of ids, but a single alias can arrive as a bare
  // string (JSON-LD compaction collapses a one-element set, and the raw-input
  // fallback preserves whatever the peer sent). Accept either shape and
  // normalise to an array so consumers see one consistent type.
  alsoKnownAs: z
    .union([z.string(), z.array(z.unknown())])
    .transform((value) =>
      (Array.isArray(value) ? value : [value]).filter(
        (item): item is string => typeof item === 'string'
      )
    )
    .optional()
    .catch(undefined),
  // Liberal but safe: a non-URL value is dropped rather than failing the actor.
  movedTo: z.string().url().optional().catch(undefined),
  // A peer may publish several keys (FEP-521a style arrays, or a key per
  // algorithm); the output stays the single key the rest of the codebase
  // verifies against.
  publicKey: z
    .union([ActorPublicKey, z.array(z.unknown())])
    .transform((value) =>
      Array.isArray(value) ? selectDefaultActorPublicKey(value) : value
    )
    .pipe(ActorPublicKey),
  endpoints: z
    .object({
      sharedInbox: z.string().url().optional()
    })
    .optional(),
  icon: ActorImage.nullish(),
  image: ActorImage.nullish(),
  attachment: z.union([ActorAttachment, ActorAttachment.array()]).optional(),
  tag: z.union([ActorTag, ActorTag.array()]).optional(),
  generator: z
    .object({
      id: z.string().optional(),
      type: z.string(),
      name: z.string().optional(),
      url: z.string().optional()
    })
    .optional()
})
export type APActor = z.infer<typeof APActor>

// Convenience aliases
export const APPerson = APActor
export type APPerson = z.infer<typeof APPerson>

export const APService = APActor
export type APService = z.infer<typeof APService>

// Backward compatibility exports (keep old names)
export const Actor = APActor
export type Actor = z.infer<typeof Actor>

export const Person = APActor
export type Person = z.infer<typeof Person>

export const Service = APActor
export type Service = z.infer<typeof Service>
