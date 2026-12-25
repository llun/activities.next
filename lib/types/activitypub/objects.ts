// ActivityPub Object types
import { z } from 'zod'

import { Collection } from './collections'

// ============================================================================
// Basic Objects
// ============================================================================

export const Image = z.object({
  type: z.literal('Image'),
  mediaType: z.string().nullish(),
  url: z.string()
})

export type Image = z.infer<typeof Image>

export const Document = z.object({
  type: z.literal('Document'),
  mediaType: z.string(),
  url: z.string(),
  thumbnailUrl: z.string().optional().nullable(),
  blurhash: z.string().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  name: z.string().optional().nullable(),
  focalPoint: z.tuple([z.number(), z.number()]).optional()
})

export type Document = z.infer<typeof Document>

export const PropertyValue = z.object({
  type: z.literal('PropertyValue'),
  name: z.string(),
  value: z.string()
})

export type PropertyValue = z.infer<typeof PropertyValue>

// ============================================================================
// Tags
// ============================================================================

export const Mention = z.object({
  type: z.literal('Mention'),
  href: z.string(),
  name: z.string()
})

export type Mention = z.infer<typeof Mention>

// Liberal on purpose: Misskey, Pleroma/Akkoma and others send hashtag names
// without the leading `#` or omit `href` entirely (Mastodon only needs `name`).
// Consumers normalise the name; storage falls back to an empty href.
export const HashTag = z.object({
  type: z.literal('Hashtag'),
  href: z.string().nullish(),
  name: z.string().min(1)
})

export type HashTag = z.infer<typeof HashTag>

export const Emoji = z.object({
  type: z.literal('Emoji'),
  id: z.string().optional(),
  name: z.string(),
  // Mastodon sends `updated`, but Misskey and others omit it.
  updated: z.string().nullish(),
  icon: Image
})

export type Emoji = z.infer<typeof Emoji>

// The tag kinds we understand and act on.
export const KnownTag = z.union([Mention, Emoji, HashTag])
export type KnownTag = z.infer<typeof KnownTag>

// Unknown or future tag kinds fall back to a loose object so a single
// unrecognised tag never rejects the whole object that carries it. Known tag
// types are matched first; the loose object only catches the remainder.
export const Tag = z.union([Mention, Emoji, HashTag, z.looseObject({})])
export type Tag = z.infer<typeof Tag>

// ============================================================================
// Attachments
// ============================================================================

// As with tags, an unrecognised attachment kind degrades to a loose object
// instead of failing validation for the entire object.
export const Attachment = z.union([PropertyValue, Document, z.looseObject({})])
export type Attachment = z.infer<typeof Attachment>

// ============================================================================
// Content Types (Notes, Questions, etc.)
// ============================================================================

export const BaseContent = z.object({
  id: z.string(),
  url: z
    .union([
      z.string(),
      z.array(z.union([z.string(), z.looseObject({})])),
      z.looseObject({})
    ])
    .describe('Note URL. This is optional for Pleroma')
    .nullish(),
  attributedTo: z.string().describe('Note publisher'),

  to: z.union([z.string(), z.string().array()]).nullish(),
  cc: z.union([z.string(), z.string().array()]).nullish(),

  inReplyTo: z.string().nullish(),

  // FEP-1b12: the community (Group actor) the object belongs to. Remote
  // servers send an id, a list or an embedded actor and nothing reads it
  // inbound, so accept anything; we only emit the id.
  audience: z.unknown().optional(),

  summary: z.string().describe('Note short summary').nullish(),
  summaryMap: z
    .record(z.string(), z.string())
    .describe('Note short summary in each locale')
    .nullish(),

  // `text/markdown` (PeerTube) marks `content` as markdown rather than HTML.
  mediaType: z.string().nullish().catch(undefined),
  // Original authoring source (Mastodon edits, GoToSocial, Lemmy, PeerTube).
  source: z
    .union([
      z.string(),
      z.looseObject({
        content: z.string().nullish(),
        mediaType: z.string().nullish()
      })
    ])
    .nullish()
    .catch(undefined),

  content: z
    .union([
      z.string().describe('Note content'),
      z.string().describe('Note content in array from Wordpress').array()
    ])
    .nullish(),
  contentMap: z
    .union([
      z.record(z.string(), z.string()).describe('Note content in each locale'),
      z
        .string()
        .describe(
          'Some activity pub server use content map as array with content in the first element'
        )
        .array()
    ])
    .nullish(),
  replies: z.union([z.string(), Collection, z.looseObject({})]).nullish(),
  likes: z.union([z.string(), Collection, z.looseObject({})]).nullish(),
  shares: z.union([z.string(), Collection, z.looseObject({})]).nullish(),

  attachment: z.union([Attachment, Attachment.array()]).nullish(),
  tag: z.union([Tag, Tag.array()]).nullish(),
  // Mastodon's "mark media as sensitive" flag (`as:sensitive`). Separate from
  // `summary`: a note can hide its media without a content warning. A value
  // that is not a boolean reads as absent rather than rejecting the note.
  sensitive: z.boolean().nullish().catch(undefined),

  // Quote-post fields (FEP-044f / Mastodon 4.5). Kept liberal: the target may be
  // a bare id string or an embedded object (`quote`), and legacy servers carry
  // it under compat aliases. `quoteAuthorization` is the hosted stamp id; the
  // `interactionPolicy` object is tolerated but not validated here. The object
  // form is a loose object (no required `id`) so an unusual/blank-node quote
  // value never rejects the whole note — getQuoteTargetId reads `.id` defensively.
  quote: z
    .union([z.string(), z.looseObject({})])
    .nullish()
    .catch(undefined),
  quoteUrl: z.string().nullish().catch(undefined),
  quoteUri: z.string().nullish().catch(undefined),
  _misskey_quote: z.string().nullish().catch(undefined),
  quoteAuthorization: z.string().nullish().catch(undefined),
  interactionPolicy: z.looseObject({}).nullish().catch(undefined),

  published: z.string().describe('Object published datetime'),
  updated: z.string().describe('Object updated datetime').nullish()
})

export type BaseContent = z.infer<typeof BaseContent>

/**
 * Note content type - the standard ActivityPub content type.
 */
export const ENTITY_TYPE_NOTE = 'Note'
export const Note = BaseContent.extend({
  type: z.literal(ENTITY_TYPE_NOTE)
})
export type Note = z.infer<typeof Note>

/**
 * Poll option representation in ActivityPub Question
 * Each option is a Note with a name (the option text) and replies collection (vote count)
 */
export const QuestionOption = z.object({
  type: z.literal('Note'),
  name: z.string().describe('The text of the poll option'),
  replies: z
    .object({
      type: z.literal('Collection'),
      totalItems: z.number().describe('The number of votes for this option')
    })
    .nullish()
})

export type QuestionOption = z.infer<typeof QuestionOption>

/**
 * Question content type for polls.
 */
export const ENTITY_TYPE_QUESTION = 'Question'
export const Question = BaseContent.extend({
  type: z.literal(ENTITY_TYPE_QUESTION),

  endTime: z
    .string()
    .describe('Question end time in ISO 8601 datetime format')
    .optional(),
  // A datetime string once the poll closed (Mastodon); some servers send a
  // bare boolean instead, which must not fail the whole Question.
  closed: z
    .union([z.string(), z.boolean()])
    .describe(
      'The datetime when the poll was closed, in ISO 8601 format. Used when a poll is closed early'
    )
    .nullish(),

  // Single-choice poll options (mutually exclusive with anyOf). A single-option
  // poll can arrive as a bare object (JSON-LD compaction collapses a one-element
  // set, and the raw-input fallback preserves whatever the peer sent), so accept
  // either shape and normalise to an array.
  oneOf: z
    .union([QuestionOption, QuestionOption.array()])
    .transform((value) => (Array.isArray(value) ? value : [value]))
    .describe('Poll options for single-choice polls')
    .optional(),
  // Multiple-choice poll options (mutually exclusive with oneOf)
  anyOf: z
    .union([QuestionOption, QuestionOption.array()])
    .transform((value) => (Array.isArray(value) ? value : [value]))
    .describe('Poll options for multiple-choice polls')
    .optional(),

  // Misskey extension for total unique voters
  votersCount: z
    .number()
    .describe('Total number of unique voters (Misskey extension)')
    .optional()
    .catch(undefined)
})
export type Question = z.infer<typeof Question>

/**
 * Image content type used by Pixelfed and similar services.
 * Extends BaseContent with image-specific properties.
 */
export const ImageContent = BaseContent.extend({
  type: z.literal('Image'),
  name: z.string().nullish(),
  mediaType: z.string().nullish(),
  width: z.number().nullish(),
  height: z.number().nullish(),
  blurhash: z.string().nullish().catch(undefined),
  focalPoint: z.array(z.number()).nullish().catch(undefined)
})
export type ImageContent = z.infer<typeof ImageContent>

/**
 * Page content type used by WriteFreely and similar services.
 */
export const PageContent = BaseContent.extend({
  type: z.literal('Page'),
  name: z.string().nullish(),
  mediaType: z.string().nullish(),
  width: z.number().nullish(),
  height: z.number().nullish(),
  blurhash: z.string().nullish().catch(undefined)
})
export type PageContent = z.infer<typeof PageContent>

/**
 * Article content type used by blogs and similar services.
 */
export const ArticleContent = BaseContent.extend({
  type: z.literal('Article'),
  name: z.string().nullish()
})
export type ArticleContent = z.infer<typeof ArticleContent>

/**
 * Video content type used by PeerTube and similar services.
 */
export const VideoContent = BaseContent.extend({
  type: z.literal('Video'),
  name: z.string().nullish(),
  mediaType: z.string().nullish(),
  width: z.number().nullish(),
  height: z.number().nullish(),
  blurhash: z.string().nullish().catch(undefined),
  focalPoint: z.array(z.number()).nullish().catch(undefined),
  icon: z
    .union([
      z.string(),
      z.looseObject({}),
      z.array(z.union([z.string(), z.looseObject({})]))
    ])
    .nullish()
})
export type VideoContent = z.infer<typeof VideoContent>

/**
 * Audio content type used by Funkwhale and similar services.
 */
export const AudioContent = BaseContent.extend({
  type: z.literal('Audio'),
  name: z.string().nullish(),
  mediaType: z.string().nullish(),
  duration: z.string().nullish()
})
export type AudioContent = z.infer<typeof AudioContent>

/**
 * Event content type used by Mobilizon, Gancio and similar services.
 */
export const EventContent = BaseContent.extend({
  type: z.literal('Event'),
  name: z.string().nullish(),
  startTime: z.string().nullish(),
  endTime: z.string().nullish(),
  location: z
    .union([
      z.string(),
      z.looseObject({}),
      z.array(z.union([z.string(), z.looseObject({})]))
    ])
    .nullish()
})
export type EventContent = z.infer<typeof EventContent>

// ============================================================================
// Tombstone (Deleted Object)
// ============================================================================

export const ENTITY_TYPE_TOMBSTONE = 'Tombstone'
export const Tombstone = z.object({
  type: z.literal(ENTITY_TYPE_TOMBSTONE),
  id: z.string()
})
export type Tombstone = z.infer<typeof Tombstone>
