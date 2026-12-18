import { cdata, escapeXml, toRfc822Date } from './xml'

// An RSS 2.0 document with the Media RSS extension for attachments, the shape
// Mastodon's account and tag feeds have. Every value is escaped here; only
// `descriptionHtml` is HTML, and it must already be sanitized by the caller.

export type RssMedium = 'image' | 'video' | 'audio' | 'document'

export interface RssMedia {
  url: string
  type: string
  medium: RssMedium
  description?: string
  width?: number
  height?: number
  thumbnailUrl?: string
  // Mastodon's `media:rating`: `adult` for a sensitive post's media.
  adult: boolean
}

export interface RssItem {
  guid: string
  link: string
  title?: string
  pubDate: number
  descriptionHtml: string
  media: RssMedia[]
  categories: string[]
}

export interface RssChannel {
  title: string
  description: string
  link: string
  // The feed's own address (`atom:link rel="self"`).
  selfUrl: string
  image?: { url: string; title: string; link: string }
}

const element = (name: string, value: string) =>
  `<${name}>${escapeXml(value)}</${name}>`

const attributes = (values: Record<string, string | number | undefined>) =>
  Object.entries(values)
    .filter(([, value]) => value !== undefined && value !== '')
    .map(([key, value]) => ` ${key}="${escapeXml(String(value))}"`)
    .join('')

const renderMedia = (media: RssMedia) => {
  const children = [
    `<media:rating scheme="urn:simple">${media.adult ? 'adult' : 'nonadult'}</media:rating>`,
    media.description
      ? `<media:description type="plain">${escapeXml(media.description)}</media:description>`
      : '',
    media.thumbnailUrl
      ? `<media:thumbnail${attributes({ url: media.thumbnailUrl })}/>`
      : ''
  ].join('')
  return `<media:content${attributes({
    url: media.url,
    type: media.type,
    medium: media.medium,
    width: media.width,
    height: media.height
  })}>${children}</media:content>`
}

const renderItem = (item: RssItem) =>
  [
    '<item>',
    item.title ? element('title', item.title) : '',
    `<guid isPermaLink="true">${escapeXml(item.guid)}</guid>`,
    element('link', item.link),
    element('pubDate', toRfc822Date(item.pubDate)),
    `<description>${cdata(item.descriptionHtml)}</description>`,
    ...item.media.map(renderMedia),
    ...item.categories.map((category) => element('category', category)),
    '</item>'
  ].join('')

export const renderRss = (channel: RssChannel, items: RssItem[]): string => {
  const lastBuildDate = items.reduce<number | null>(
    (latest, item) =>
      latest === null || item.pubDate > latest ? item.pubDate : latest,
    null
  )
  return [
    '<?xml version="1.0" encoding="UTF-8"?>\n',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">',
    '<channel>',
    element('title', channel.title),
    element('description', channel.description),
    element('link', channel.link),
    `<atom:link${attributes({ href: channel.selfUrl, rel: 'self', type: 'application/rss+xml' })}/>`,
    channel.image
      ? `<image>${element('url', channel.image.url)}${element('title', channel.image.title)}${element('link', channel.image.link)}</image>`
      : '',
    lastBuildDate !== null
      ? element('lastBuildDate', toRfc822Date(lastBuildDate))
      : '',
    element('generator', 'Activities.next'),
    ...items.map(renderItem),
    '</channel>',
    '</rss>\n'
  ].join('')
}
