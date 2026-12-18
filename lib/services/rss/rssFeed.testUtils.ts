import { XMLParser, XMLValidator } from 'fast-xml-parser'

import type { Database } from '@/lib/database/types'
import type { Actor } from '@/lib/types/domain/actor'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

// Shared by the RSS route tests: accounts and statuses on a real database, and
// a strict XML parse of a feed body.

export const createFeedAccount = async (
  database: Database,
  {
    username,
    domain,
    verificationCode
  }: { username: string; domain: string; verificationCode?: string }
): Promise<Actor> => {
  await database.createAccount({
    email: `${username}@${domain}`,
    username,
    passwordHash: 'password-hash',
    domain,
    privateKey: 'private-key',
    publicKey: 'public-key',
    ...(verificationCode ? { verificationCode } : null)
  })
  const actor = await database.getActorFromUsername({ username, domain })
  if (!actor) throw new Error(`No actor for ${username}@${domain}`)
  return actor
}

export type Audience = 'public' | 'unlisted' | 'private' | 'direct'

export const getAddressing = (actor: Actor, audience: Audience) => {
  const followers = `${actor.id}/followers`
  switch (audience) {
    case 'public':
      return { to: [ACTIVITY_STREAM_PUBLIC], cc: [followers] }
    case 'unlisted':
      return { to: [followers], cc: [ACTIVITY_STREAM_PUBLIC] }
    case 'private':
      return { to: [followers], cc: [] }
    case 'direct':
      return { to: ['https://elsewhere.example/users/friend'], cc: [] }
  }
}

export const createFeedNote = (
  database: Database,
  actor: Actor,
  {
    slug,
    audience = 'public',
    createdAt,
    text = slug,
    summary,
    reply
  }: {
    slug: string
    audience?: Audience
    createdAt: number
    text?: string
    summary?: string
    reply?: string
  }
) => {
  const id = `${actor.id}/statuses/${slug}`
  return database.createNote({
    id,
    url: `https://${actor.domain}/@${actor.username}/${slug}`,
    actorId: actor.id,
    text,
    summary,
    reply,
    createdAt,
    ...getAddressing(actor, audience)
  })
}

const XML_PARSER = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  isArray: (name) => ['item', 'category', 'media:content'].includes(name)
})

type ParsedMedia = {
  '@_url'?: string
  '@_medium'?: string
  'media:rating'?: string | { '#text': string }
  'media:description'?: string | { '#text': string }
}
type ParsedItem = {
  title?: string
  guid?: string | { '#text': string }
  link?: string
  pubDate?: string
  description?: string
  category?: string[]
  'media:content'?: ParsedMedia[]
}
type ParsedChannel = {
  title?: string
  link?: string
  description?: string
  image?: { url?: string; title?: string; link?: string }
  item?: ParsedItem[]
}

const textOf = (value: string | { '#text': string } | undefined) =>
  value === undefined
    ? null
    : typeof value === 'string'
      ? value
      : value['#text']

/** Parses a feed body, failing on any well-formedness error. */
export const parseFeed = (xml: string) => {
  const validation = XMLValidator.validate(xml)
  if (validation !== true) {
    throw new Error(`Malformed feed (${validation.err.msg}): ${xml}`)
  }
  const channel: ParsedChannel = XML_PARSER.parse(xml).rss.channel
  const items = (channel.item ?? []).map((item) => ({
    title: item.title ?? null,
    guid: textOf(item.guid),
    link: item.link ?? null,
    pubDate: item.pubDate ?? null,
    description: item.description ?? null,
    categories: item.category ?? [],
    media: (item['media:content'] ?? []).map((media) => ({
      url: media['@_url'] ?? null,
      medium: media['@_medium'] ?? null,
      rating: textOf(media['media:rating']),
      description: textOf(media['media:description'])
    }))
  }))
  return {
    channel,
    guids: items.map((item) => item.guid),
    items
  }
}
