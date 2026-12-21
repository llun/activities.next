import { parseCid } from '@atproto/lex-data'
import {
  isValidAtUri,
  isValidDatetime,
  isValidDid,
  isValidLanguage,
  isValidNsid,
  isValidTid,
  isValidUri
} from '@atproto/syntax'
import { z } from 'zod'

import {
  countBlueskyGraphemes,
  countBlueskyUtf8Bytes
} from '@/lib/utils/blueskyText'

import { PdsValidationError } from './errors'

// Pinned schemas of the records the official Bluesky app writes, from the
// published lexicons: required fields, types and limits are strict, unknown
// fields pass (`looseObject`), and an open union accepts a `$type` it does not
// know, as lexicon validation does. String `maxLength`/`minLength` are UTF-8
// bytes, `maxGraphemes` graphemes, as the lexicon spec counts them.

type TextLimits = {
  minLength?: number
  maxLength?: number
  maxGraphemes?: number
}

const text = ({ minLength, maxLength, maxGraphemes }: TextLimits = {}) =>
  z.string().superRefine((value, ctx) => {
    const bytes = countBlueskyUtf8Bytes(value)
    if (minLength !== undefined && bytes < minLength) {
      ctx.addIssue({
        code: 'custom',
        message: `must not be shorter than ${minLength} characters`
      })
    }
    if (maxLength !== undefined && bytes > maxLength) {
      ctx.addIssue({
        code: 'custom',
        message: `must not be longer than ${maxLength} characters`
      })
    }
    if (
      maxGraphemes !== undefined &&
      countBlueskyGraphemes(value) > maxGraphemes
    ) {
      ctx.addIssue({
        code: 'custom',
        message: `must not be longer than ${maxGraphemes} graphemes`
      })
    }
  })

const formatted = (check: (value: string) => boolean, format: string) =>
  z.string().refine(check, `must be a valid ${format}`)

const isCidString = (value: string) => {
  try {
    parseCid(value)
    return true
  } catch {
    return false
  }
}

const datetime = formatted(isValidDatetime, 'datetime')
const atUri = formatted(isValidAtUri, 'at-uri')
const did = formatted(isValidDid, 'did')
const uri = formatted(isValidUri, 'uri')
const language = formatted(isValidLanguage, 'language')
const cid = formatted(isCidString, 'cid')

const strongRef = z.looseObject({ uri: atUri, cid })

const acceptsMime = (accept: string[], mimeType: string) =>
  accept.some((pattern) =>
    pattern.endsWith('/*')
      ? mimeType.startsWith(pattern.slice(0, -1))
      : mimeType === pattern
  )

// Exactly the four keys of a typed blob ref: one with any other key is not a
// blob ref to the repo, so it would skip the stored-blob check.
const blob = (accept: string[], maxSize: number) =>
  z
    .strictObject({
      $type: z.literal('blob'),
      ref: z.strictObject({ $link: cid }),
      mimeType: z.string(),
      size: z.number().int().min(0)
    })
    .superRefine((value, ctx) => {
      if (!acceptsMime(accept, value.mimeType)) {
        ctx.addIssue({
          code: 'custom',
          message: `mimeType must be ${accept.join(', ')}`
        })
      }
      if (value.size > maxSize) {
        ctx.addIssue({
          code: 'custom',
          message: `size must be at most ${maxSize} bytes`
        })
      }
    })

const PNG_OR_JPEG = ['image/png', 'image/jpeg']

// An open union: a known `$type` must match its schema; any other `$type`
// passes, as lexicon unions are open unless marked closed. `nsid#main` names
// the same member as `nsid`.
const openUnion = (members: Record<string, z.ZodType>) =>
  z.looseObject({ $type: z.string() }).superRefine((value, ctx) => {
    const type = value.$type.replace(/#main$/, '')
    if (!Object.hasOwn(members, type)) return
    const schema = members[type]
    const result = schema.safeParse(value)
    if (result.success) return
    for (const issue of result.error.issues) {
      ctx.addIssue({ code: 'custom', message: issue.message, path: issue.path })
    }
  })

const selfLabels = openUnion({
  'com.atproto.label.defs#selfLabels': z.looseObject({
    values: z.array(z.looseObject({ val: text({ maxLength: 128 }) })).max(10)
  })
})

const facet = z.looseObject({
  index: z.looseObject({
    byteStart: z.number().int().min(0),
    byteEnd: z.number().int().min(0)
  }),
  features: z.array(
    openUnion({
      'app.bsky.richtext.facet#mention': z.looseObject({ did }),
      'app.bsky.richtext.facet#link': z.looseObject({ uri }),
      'app.bsky.richtext.facet#tag': z.looseObject({
        tag: text({ maxLength: 640, maxGraphemes: 64 })
      })
    })
  )
})

const aspectRatio = z.looseObject({
  width: z.number().int().min(1),
  height: z.number().int().min(1)
})

const embedImages = z.looseObject({
  images: z
    .array(
      z.looseObject({
        image: blob(['image/*'], 2_000_000),
        alt: z.string(),
        aspectRatio: aspectRatio.optional()
      })
    )
    .max(4)
})

const embedVideo = z.looseObject({
  video: blob(['video/mp4'], 300_000_000),
  captions: z
    .array(z.looseObject({ lang: language, file: blob(['text/vtt'], 20_000) }))
    .max(20)
    .optional(),
  alt: z.string().optional(),
  aspectRatio: aspectRatio.optional()
})

// zod checks the item count before any item (pinned in lexicons.test.ts), so
// an oversized list is refused without reading it.
const embedGallery = z.looseObject({
  items: z
    .array(
      openUnion({
        'app.bsky.embed.gallery#image': z.looseObject({
          image: blob(['image/*'], 2_000_000),
          alt: z.string(),
          aspectRatio
        })
      })
    )
    .max(20)
})

const embedExternal = z.looseObject({
  external: z.looseObject({
    uri,
    title: z.string(),
    description: z.string(),
    thumb: blob(['image/*'], 1_000_000).optional()
  })
})

const embedRecord = z.looseObject({ record: strongRef })

const media = {
  'app.bsky.embed.images': embedImages,
  'app.bsky.embed.video': embedVideo,
  'app.bsky.embed.gallery': embedGallery,
  'app.bsky.embed.external': embedExternal
}

const description = text({ maxLength: 3000, maxGraphemes: 300 })

const RECORD_SCHEMAS: Record<string, z.ZodType> = {
  'app.bsky.feed.post': z.looseObject({
    text: text({ maxLength: 3000, maxGraphemes: 300 }),
    facets: z.array(facet).optional(),
    reply: z.looseObject({ root: strongRef, parent: strongRef }).optional(),
    embed: openUnion({
      ...media,
      'app.bsky.embed.record': embedRecord,
      'app.bsky.embed.recordWithMedia': z.looseObject({
        record: embedRecord,
        media: openUnion(media)
      })
    }).optional(),
    langs: z.array(language).max(3).optional(),
    labels: selfLabels.optional(),
    tags: z
      .array(text({ maxLength: 640, maxGraphemes: 64 }))
      .max(8)
      .optional(),
    createdAt: datetime
  }),
  'app.bsky.feed.like': z.looseObject({
    subject: strongRef,
    createdAt: datetime,
    via: strongRef.optional()
  }),
  'app.bsky.feed.repost': z.looseObject({
    subject: strongRef,
    createdAt: datetime,
    via: strongRef.optional()
  }),
  'app.bsky.feed.threadgate': z.looseObject({
    post: atUri,
    allow: z
      .array(
        openUnion({
          'app.bsky.feed.threadgate#listRule': z.looseObject({ list: atUri })
        })
      )
      .max(5)
      .optional(),
    createdAt: datetime,
    hiddenReplies: z.array(atUri).max(300).optional()
  }),
  'app.bsky.feed.postgate': z.looseObject({
    createdAt: datetime,
    post: atUri,
    detachedEmbeddingUris: z.array(atUri).max(50).optional(),
    embeddingRules: z
      .array(z.looseObject({ $type: z.string() }))
      .max(5)
      .optional()
  }),
  'app.bsky.feed.generator': z.looseObject({
    did,
    displayName: text({ maxLength: 240, maxGraphemes: 24 }),
    description: description.optional(),
    descriptionFacets: z.array(facet).optional(),
    avatar: blob(PNG_OR_JPEG, 1_000_000).optional(),
    acceptsInteractions: z.boolean().optional(),
    labels: selfLabels.optional(),
    contentMode: z.string().optional(),
    createdAt: datetime
  }),
  'app.bsky.graph.follow': z.looseObject({
    subject: did,
    createdAt: datetime,
    via: strongRef.optional()
  }),
  'app.bsky.graph.block': z.looseObject({ subject: did, createdAt: datetime }),
  'app.bsky.graph.list': z.looseObject({
    purpose: z.string(),
    name: text({ minLength: 1, maxLength: 64 }),
    description: description.optional(),
    descriptionFacets: z.array(facet).optional(),
    avatar: blob(PNG_OR_JPEG, 1_000_000).optional(),
    labels: selfLabels.optional(),
    createdAt: datetime
  }),
  'app.bsky.graph.listitem': z.looseObject({
    subject: did,
    list: atUri,
    createdAt: datetime
  }),
  'app.bsky.graph.listblock': z.looseObject({
    subject: atUri,
    createdAt: datetime
  }),
  'app.bsky.graph.starterpack': z.looseObject({
    name: text({ minLength: 1, maxLength: 500, maxGraphemes: 50 }),
    description: description.optional(),
    descriptionFacets: z.array(facet).optional(),
    list: atUri,
    feeds: z
      .array(z.looseObject({ uri: atUri }))
      .max(3)
      .optional(),
    createdAt: datetime
  }),
  'app.bsky.actor.profile': z.looseObject({
    displayName: text({ maxLength: 640, maxGraphemes: 64 }).optional(),
    description: text({ maxLength: 2560, maxGraphemes: 256 }).optional(),
    pronouns: text({ maxLength: 200, maxGraphemes: 20 }).optional(),
    website: uri.optional(),
    avatar: blob(PNG_OR_JPEG, 1_000_000).optional(),
    banner: blob(PNG_OR_JPEG, 1_000_000).optional(),
    labels: selfLabels.optional(),
    joinedViaStarterPack: strongRef.optional(),
    pinnedPost: strongRef.optional(),
    createdAt: datetime.optional()
  }),
  'app.bsky.actor.contentVisibilityDeclaration': z.looseObject({
    hideFromAlgorithmicRecommendations: z.boolean()
  }),
  'chat.bsky.actor.declaration': z.looseObject({ allowIncoming: z.string() })
}

// The lexicon `key` of each known collection: `tid`, `nsid`, `any` or
// `literal:<value>`. Collections not listed here are unknown to us.
const RECORD_KEY_TYPES: Record<string, string> = {
  'app.bsky.feed.post': 'tid',
  'app.bsky.feed.like': 'tid',
  'app.bsky.feed.repost': 'tid',
  'app.bsky.feed.threadgate': 'tid',
  'app.bsky.feed.postgate': 'tid',
  'app.bsky.feed.generator': 'any',
  'app.bsky.graph.follow': 'tid',
  'app.bsky.graph.block': 'tid',
  'app.bsky.graph.list': 'tid',
  'app.bsky.graph.listitem': 'tid',
  'app.bsky.graph.listblock': 'tid',
  'app.bsky.graph.starterpack': 'tid',
  'app.bsky.actor.profile': 'literal:self',
  'app.bsky.actor.contentVisibilityDeclaration': 'literal:self',
  'chat.bsky.actor.declaration': 'literal:self'
}

// The reference's `recordKey` schemas: a `tid` is a TID, an `nsid` an NSID, a
// `literal:<value>` exactly that value, and `any` any valid record key (already
// checked before this runs). A missing rkey becomes a generated TID, so it
// satisfies `tid` and `any` only.
const assertValidRecordKeyForCollection = (
  collection: string,
  rkey: string | undefined
): void => {
  const keyType = Object.hasOwn(RECORD_KEY_TYPES, collection)
    ? RECORD_KEY_TYPES[collection]
    : undefined
  if (!keyType) return
  const valid =
    keyType === 'any'
      ? true
      : keyType === 'tid'
        ? rkey === undefined || isValidTid(rkey)
        : keyType === 'nsid'
          ? rkey !== undefined && isValidNsid(rkey)
          : rkey === keyType.slice('literal:'.length)
  if (!valid) {
    throw new PdsValidationError(
      `Invalid record key for ${collection}: ${rkey ?? 'a generated TID'} does not match ${keyType}`
    )
  }
}

export type PdsValidationStatus = 'valid' | 'unknown'

/**
 * Checks a record an app writes before it reaches the repo: its `$type` is the
 * collection (a missing one is accepted here; `preparePdsRecordPayload` fills it
 * in from the collection), and, unless `validate` is false, its rkey matches
 * the collection's lexicon key and a known collection matches its lexicon
 * (else `InvalidRequest`). An unknown collection passes as `unknown`, except
 * with `validate: true`, which refuses it.
 */
export const validatePdsRecord = ({
  collection,
  rkey,
  record,
  validate
}: {
  collection: string
  rkey?: string
  record: Record<string, unknown>
  validate?: boolean
}): PdsValidationStatus | undefined => {
  if (record.$type !== undefined && record.$type !== collection) {
    throw new PdsValidationError(
      `Invalid $type: expected ${collection}, got ${typeof record.$type === 'string' ? record.$type : typeof record.$type}`
    )
  }
  if (validate === false) return undefined
  const schema = Object.hasOwn(RECORD_SCHEMAS, collection)
    ? RECORD_SCHEMAS[collection]
    : undefined
  if (!schema) {
    if (validate === true) {
      throw new PdsValidationError(
        `Unknown lexicon type: ${collection}`,
        'InvalidRequest'
      )
    }
    return 'unknown'
  }
  assertValidRecordKeyForCollection(collection, rkey)
  const result = schema.safeParse(record)
  if (!result.success) {
    const issue = result.error.issues[0]
    const path = ['Record', ...issue.path.map(String)].join('/')
    throw new PdsValidationError(
      `Invalid ${collection} record: ${path} ${issue.message}`,
      'InvalidRequest'
    )
  }
  return 'valid'
}
