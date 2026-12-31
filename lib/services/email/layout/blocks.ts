import { type EmailBrand, brandAssetURL } from '@/lib/services/email/brand'
import { escapeHtml } from '@/lib/utils/text/escapeHtml'

import { QuoteAuthor, getInitials, getMonogramColor } from './actorDisplay'
import {
  AVATAR_SIZE,
  BORDER,
  BORDER_SUBTLE,
  BUTTON_BACKGROUND,
  BUTTON_EDGE,
  BUTTON_TEXT,
  FONT_STACK,
  INSET_BACKGROUND,
  MAP_BACKGROUND,
  MONO_STACK,
  QUOTE_LINK,
  RADIUS_CONTROL,
  RADIUS_INSET,
  RADIUS_MEDIA,
  TEXT,
  TEXT_BODY,
  TEXT_CHROME,
  TEXT_LINK,
  TEXT_MUTED,
  TEXT_STRONG
} from './theme'
import {
  EMAIL_ICON_TONES,
  EMAIL_ICON_TYPES,
  type EmailIconType,
  getEmailIconPath
} from './typeIcons'

/**
 * One row of an email card. Every builder produces BOTH media at once, so a
 * block can never exist in the HTML part and be missing from the plain-text
 * part — which is how the two halves used to drift apart.
 *
 * `text` may be empty for a block that adds nothing to the text alternative
 * (the fallback-URL paragraph, whose URL the button line already carried).
 */
export interface EmailBlock {
  readonly html: string
  readonly text: string
}

/**
 * A run inside a paragraph or headline: plain text, a link, a bolded fragment,
 * or a person's name linked to their profile.
 */
export type Inline =
  | string
  | { readonly label: string; readonly href: string }
  | { readonly strong: string }
  | { readonly name: string; readonly href: string }

export type InlineContent = string | readonly Inline[]

const EMPTY_BLOCK: EmailBlock = { html: '', text: '' }

// `mailto:` is allowed alongside http(s) because the actor-deleted notice links
// the instance contact address. Everything else — `javascript:`, `data:`, and
// any relative path, which no mail client can resolve — is refused. Remote
// actors control `status.url`, so this is a live vector, not a formality.
const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

const safeUrl = (url: string): string | null => {
  try {
    return SAFE_PROTOCOLS.has(new URL(url).protocol) ? url : null
  } catch {
    return null
  }
}

/**
 * An image `src` is stricter than a link `href`: only http(s) can load, and a
 * `mailto:` or `data:` source is inert at best, so it is refused rather than
 * emitted.
 */
const safeImageUrl = (url: string): string | null => {
  try {
    const { protocol } = new URL(url)
    return protocol === 'http:' || protocol === 'https:' ? url : null
  } catch {
    return null
  }
}

const toInlines = (content: InlineContent): readonly Inline[] =>
  typeof content === 'string' ? [content] : content

/**
 * A name links to the profile in the surrounding text's own colour and weight,
 * with no underline, as the web draws a name in a notification. It is a real
 * link on purpose: Apple Mail turns any text that looks like a web address (a
 * Bluesky handle used as a display name, `someone.bsky.social`) into its own
 * blue underlined link, and it leaves text that is already a link alone.
 *
 * The colour is written out rather than `inherit`, which Outlook's Word engine
 * ignores on a link and paints its default blue.
 */
const renderNameHtml = (name: string, href: string, color: string): string => {
  const safe = safeUrl(href)
  if (!safe) return escapeHtml(name)
  return `<a href="${escapeHtml(safe)}" style="color:${color};font-weight:inherit;text-decoration:none;">${escapeHtml(name)}</a>`
}

/** `textColor` is the colour of the text the runs sit in, which a name keeps. */
const renderInlineHtml = (content: InlineContent, textColor: string): string =>
  toInlines(content)
    .map((part) => {
      if (typeof part === 'string') return escapeHtml(part)
      if ('name' in part) return renderNameHtml(part.name, part.href, textColor)
      if ('strong' in part) {
        return `<strong style="font-weight:600;color:${TEXT};">${escapeHtml(part.strong)}</strong>`
      }
      const href = safeUrl(part.href)
      // An unusable href degrades to plain text rather than a dead or dangerous
      // link — the sentence still reads correctly without it.
      if (!href) return escapeHtml(part.label)
      return `<a href="${escapeHtml(href)}" style="color:${TEXT_LINK};text-decoration:underline;">${escapeHtml(part.label)}</a>`
    })
    .join('')

const renderInlineText = (content: InlineContent): string =>
  toInlines(content)
    .map((part) => {
      if (typeof part === 'string') return part
      // The text part names the person without the profile URL: the button
      // line under the headline already carries the link that matters.
      if ('name' in part) return part.name
      if ('strong' in part) return part.strong
      const href = safeUrl(part.href)
      // Don't repeat the destination when the label already is it — a mailto
      // link labelled with its own address would read "a@b (mailto:a@b)".
      if (!href || href === part.label || href === `mailto:${part.label}`) {
        return part.label
      }
      return `${part.label} (${href})`
    })
    .join('')

/**
 * The one-line statement of what happened. Sentence case, never a greeting.
 * A person named in it is a `{ name, href }` run, linked to their profile.
 */
export const headline = (content: InlineContent): EmailBlock => ({
  html: `<h1 style="margin:0 0 12px;font-family:${FONT_STACK};font-size:19px;font-weight:600;letter-spacing:-0.01em;line-height:1.35;color:${TEXT};word-wrap:break-word;overflow-wrap:anywhere;">${renderInlineHtml(content, TEXT)}</h1>`,
  text: renderInlineText(content)
})

/**
 * Body copy under the headline.
 *
 * `tight` shrinks the bottom margin for a paragraph that runs straight into a
 * following block. It looks like a no-op and is not: in a standards engine the
 * 4px collapses with the next block's 20px `margin-top` to 20px — the same gap
 * the default would give — but Outlook's Word engine does not collapse margins
 * at all. There it sums, so `tight` yields 4+20=24px against the 20px every
 * other client shows, where the default would give 40px. It exists to keep
 * Outlook close to the design, and removing it would widen that gap, not
 * tidy up dead code.
 */
export const paragraph = (
  content: InlineContent,
  options: { tight?: boolean } = {}
): EmailBlock => ({
  html: `<p style="margin:0 0 ${options.tight ? '4px' : '20px'};font-family:${FONT_STACK};font-size:14px;line-height:1.65;color:${TEXT_BODY};word-wrap:break-word;">${renderInlineHtml(content, TEXT_BODY)}</p>`,
  text: renderInlineText(content)
})

/**
 * The notification's type tile above the headline, as the web leads each
 * notification row with it: a 28px tinted square with a 2px corner holding the
 * 15px glyph. The glyph is an image, so with images blocked the tile shows
 * empty in its tint; `alt` stays empty because the headline already says what
 * happened. Like the header logo, the image comes from the configured host
 * unless the brand serves its own (`brandAssetURL`).
 * The tile adds nothing to the plain-text part.
 */
export const typeIcon = (
  type: EmailIconType,
  brand?: EmailBrand
): EmailBlock => {
  const { tile } = EMAIL_ICON_TONES[EMAIL_ICON_TYPES[type]]
  const src = brandAssetURL(getEmailIconPath(type), brand)
  return {
    html:
      // The gap to the headline is padding on an outer cell: Outlook's Word
      // engine ignores a margin on a table.
      `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding:0 0 14px;">` +
      `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>` +
      `<td width="28" height="28" align="center" valign="middle" bgcolor="${tile}" style="width:28px;height:28px;background-color:${tile};border-radius:${RADIUS_CONTROL};">` +
      `<img src="${escapeHtml(src)}" width="15" height="15" alt="" style="display:block;width:15px;height:15px;margin:0 auto;border:0;">` +
      `</td></tr></table></td></tr></table>`,
    text: ''
  }
}

/** Small muted caption above a quote block — "Your post:", "Reply:". */
export const label = (text: string): EmailBlock => ({
  html: `<p style="margin:0 0 8px;font-family:${FONT_STACK};font-size:13px;color:${TEXT_MUTED};">${escapeHtml(text)}</p>`,
  text
})

/**
 * The single call to action. Bulletproof shape: the background sits on the
 * `td` (Outlook ignores the anchor's `border-radius` and would otherwise render
 * white-on-white) and the anchor is `display:block` so the whole box is a hit
 * target.
 *
 * Returns an empty block for an unusable URL, so a hostile `status.url` yields
 * an email with no button rather than a dangerous one.
 */
export const button = (options: { label: string; url: string }): EmailBlock => {
  const url = safeUrl(options.url)
  if (!url) return EMPTY_BLOCK
  return {
    html:
      `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>` +
      // mso-padding-alt gives Outlook the padding it otherwise loses: the Word
      // engine ignores `display:block`, so the anchor stays inline and its
      // vertical padding adds no height to the line box — leaving a 20px-tall
      // orange strip instead of a 40px button.
      // The keycap edge is a border, not the web's inset box-shadow, which
      // Outlook and Gmail drop: 1px round the button and 3px along the bottom,
      // the web's 1px border plus its 2px inset edge. The anchor's padding
      // gives those 4px back (9px top, 7px bottom), so the button stays 40px
      // tall with its label 10px from either outer edge.
      `<td align="center" bgcolor="${BUTTON_BACKGROUND}" style="background-color:${BUTTON_BACKGROUND};border:1px solid ${BUTTON_EDGE};border-bottom:3px solid ${BUTTON_EDGE};border-radius:${RADIUS_CONTROL};mso-padding-alt:9px 20px 7px;">` +
      // mso-padding-alt:0 on the anchor is the other half of the recipe: Word
      // DOES apply horizontal padding to an inline element, so without the
      // reset the button gets the cell's 20px plus the anchor's 20px on each
      // side. Every other client ignores the property.
      `<a href="${escapeHtml(url)}" style="display:block;padding:9px 20px 7px;mso-padding-alt:0;font-family:${FONT_STACK};font-size:14px;font-weight:500;line-height:20px;color:${BUTTON_TEXT};text-decoration:none;border-radius:${RADIUS_CONTROL};">${escapeHtml(options.label)}</a>` +
      `</td></tr></table>`,
    text: `${options.label}: ${url}`
  }
}

/**
 * The copy-me-instead line under a button, for clients that strip links.
 * Contributes nothing to the text part — the button line already printed the
 * same URL, and repeating it reads as a duplicate.
 */
export const fallbackUrl = (url: string): EmailBlock => {
  const safe = safeUrl(url)
  if (!safe) return EMPTY_BLOCK
  return {
    html:
      `<p style="margin:16px 0 0;font-family:${FONT_STACK};font-size:12px;line-height:1.6;color:${TEXT_MUTED};">Or open this link in your browser:<br>` +
      // word-wrap is the Microsoft-origin property and is the only one Outlook's
      // Word engine honours; word-break covers everything else. Both are needed:
      // a real link is ~98 characters (a 43-char base64url code) or ~142 (the
      // signed sign-up code), which overflows the 544px card interior as one
      // unbreakable token.
      `<a href="${escapeHtml(safe)}" style="color:${TEXT_MUTED};text-decoration:underline;word-break:break-all;word-wrap:break-word;">${escapeHtml(safe)}</a></p>`,
    text: ''
  }
}

/**
 * The closing caveat inside the card — "if you didn't request this", link
 * expiry, who to contact. Separated from the body by a hairline rule.
 */
export const note = (content: InlineContent): EmailBlock => ({
  html: `<p style="margin:20px 0 0;padding-top:16px;border-top:1px solid ${BORDER_SUBTLE};font-family:${FONT_STACK};font-size:13px;line-height:1.6;color:${TEXT_MUTED};word-wrap:break-word;">${renderInlineHtml(content, TEXT_MUTED)}</p>`,
  text: renderInlineText(content)
})

/**
 * A post body that has ALREADY been through the sanitize/markdown pipeline.
 *
 * This is the one and only value the layout emits without escaping, which is
 * why it is a named type rather than a bare string: a plain `string` parameter
 * would make it far too easy to hand raw remote text straight into the HTML.
 * Build it with `getStatusBody`, never by hand.
 */
export interface SanitizedBody {
  readonly html: string
  readonly text: string
}

// A paragraph keeps the mail client's default gap (1em at the body's 14px) from
// the next one; only its outer edges are trimmed.
const QUOTE_PARAGRAPH_GAP = '14px'

const PARAGRAPH_OPEN_TAG = /<p(\s[^>]*)?>/g
const PRE_OPEN_TAG = /<pre(\s[^>]*)?>/g
const ANCHOR_OPEN_TAG = /<a(\s[^>]*)?>/g
const CONTENT_LINK_CLASS = /\sclass="[^"]*\b(?:mention|hashtag)\b[^"]*"/

/**
 * Inlines the two things the web stylesheet does for a post body, because an
 * email has none:
 *
 * - A bare `<p>` keeps the client's 14px top and bottom margin, which sat on
 *   top of the wrapper's own 8px and under the last line, so a quoted post
 *   started 14px below the actor row and ended 14px above the card edge. The
 *   first paragraph loses its top margin and the last its bottom one; the gap
 *   between paragraphs stays.
 * - A hashtag or mention anchor is drawn mid blue without an underline instead
 *   of the client's default blue underline. An ordinary link keeps its
 *   underline: it has no `#` or `@` to mark it as a link.
 * - A `<pre>` code block keeps its line breaks but wraps instead of scrolling
 *   or overflowing: `white-space:pre-wrap` plus the same break properties the
 *   body carries, so a long code line cannot push the card wide.
 *
 * Only literal `style` attributes are added to tags the sanitizer already
 * emitted (`p`, `a` and `pre` allow no `style` of their own), so this cannot
 * widen what a remote post may contain.
 */
const styleQuotedBody = (html: string): string => {
  let remaining = html.match(PARAGRAPH_OPEN_TAG)?.length ?? 0
  return html
    .replace(PARAGRAPH_OPEN_TAG, (_tag, attributes: string | undefined) => {
      remaining -= 1
      const margin = remaining > 0 ? `0 0 ${QUOTE_PARAGRAPH_GAP}` : '0'
      return `<p${attributes ?? ''} style="margin:${margin};">`
    })
    .replace(ANCHOR_OPEN_TAG, (tag, attributes: string | undefined) => {
      if (!attributes || !CONTENT_LINK_CLASS.test(attributes)) return tag
      return `<a${attributes} style="color:${QUOTE_LINK};text-decoration:none;">`
    })
    .replace(PRE_OPEN_TAG, (_tag, attributes: string | undefined) => {
      return `<pre${attributes ?? ''} style="white-space:pre-wrap;word-wrap:break-word;overflow-wrap:anywhere;word-break:break-word;">`
    })
}

/**
 * The muted inset card quoting an actor — their monogram, display name and
 * handle, optionally over the post body.
 *
 * `follow`/`followRequest` pass no body (the actor row is the whole point);
 * `like`/`boost` quote the RECIPIENT's own post, `mention`/`reply` the sender's.
 */
export const quote = (options: {
  author: QuoteAuthor
  body?: SanitizedBody
  /** The author's profile on the recipient's server; links the name. */
  profileUrl?: string
}): EmailBlock => {
  const { author, body, profileUrl } = options
  const initials = getInitials(author.displayName)
  const monogram = getMonogramColor(author.handle)
  const iconUrl = author.iconUrl ? safeImageUrl(author.iconUrl) : null

  // A fixed-size table holding one fixed-size cell. The cell carries `bgcolor`
  // as well as the CSS background because Outlook ignores the latter, and the
  // monogram colour also shows through while an avatar image is loading.
  // line-height equal to the height is what centres the initials vertically in
  // Outlook, which ignores flex and vertical-align on a coloured box.
  //
  // The cell keeps a READABLE font (never `font-size:0`) and the image gets the
  // initials as its `alt`. A client that blocks images, or cannot decode the
  // format (Outlook has no WebP decoder), is left with the monogram-coloured
  // disc, and the initials wherever the client renders alt text.
  const avatarFont = `color:${BUTTON_TEXT};font-family:${FONT_STACK};font-size:10px;font-weight:600;line-height:${AVATAR_SIZE}px;text-align:center;`
  const avatarCell = `width="${AVATAR_SIZE}" height="${AVATAR_SIZE}" align="center" valign="middle" bgcolor="${monogram}" style="width:${AVATAR_SIZE}px;height:${AVATAR_SIZE}px;min-width:${AVATAR_SIZE}px;border-radius:50%;overflow:hidden;background-color:${monogram};${avatarFont}`
  const avatarContent = iconUrl
    ? `<td ${avatarCell}"><img src="${escapeHtml(iconUrl)}" width="${AVATAR_SIZE}" height="${AVATAR_SIZE}" alt="${escapeHtml(initials)}" style="display:block;width:${AVATAR_SIZE}px;height:${AVATAR_SIZE}px;min-width:${AVATAR_SIZE}px;border:0;border-radius:50%;${avatarFont}"></td>`
    : `<td ${avatarCell}white-space:nowrap;">${escapeHtml(initials)}</td>`
  const avatarHtml = `<table role="presentation" width="${AVATAR_SIZE}" height="${AVATAR_SIZE}" cellpadding="0" cellspacing="0" border="0" style="width:${AVATAR_SIZE}px;height:${AVATAR_SIZE}px;min-width:${AVATAR_SIZE}px;"><tr>${avatarContent}</tr></table>`

  const bodyHtml = body
    ? `<div style="margin-top:8px;font-family:${FONT_STACK};font-size:14px;line-height:1.6;color:${TEXT_BODY};word-wrap:break-word;overflow-wrap:anywhere;word-break:break-word;">${styleQuotedBody(body.html)}</div>`
    : ''

  return {
    html:
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;width:100%;table-layout:fixed;"><tr>` +
      `<td bgcolor="${INSET_BACKGROUND}" style="background-color:${INSET_BACKGROUND};border:1px solid ${BORDER};border-radius:${RADIUS_INSET};padding:14px 16px;">` +
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;table-layout:fixed;"><tr>` +
      // The avatar is a fixed-size table NESTED in this cell, never this cell
      // itself. A coloured `<td>` stretches to the height of its row, so as
      // soon as the handle wraps on a narrow screen a cell-sized avatar turns
      // into a tall pill (Apple Mail did exactly that). This cell only reserves
      // the width; `min-width` stops the name cell squeezing it.
      `<td width="${AVATAR_SIZE}" valign="middle" style="width:${AVATAR_SIZE}px;min-width:${AVATAR_SIZE}px;padding:0;">${avatarHtml}</td>` +
      // The name and handle share ONE cell, not one cell each. An auto-layout
      // table never shrinks below its min-content width, and the handle (e.g.
      // @someone@mastodon.example) offers no break opportunity of its own, so on
      // a narrow screen (~390pt in iPhone Apple Mail) the two cells pushed the
      // row ~10px past the card's right edge. `table-layout:fixed` above and
      // on the inset table lets the single cell shrink; the handle drops under
      // the name only when the two do not fit, and an over-long handle breaks
      // (`overflow-wrap:anywhere`). A normal space plus `padding-left:2px` on
      // the handle span gives about a 6px gap between name and handle;
      // Outlook's Word engine ignores padding on a span, so there the gap is
      // just the space. `white-space:nowrap` stays OFF the name so it can
      // wrap too.
      `<td valign="middle" style="padding-left:8px;font-family:${FONT_STACK};word-wrap:break-word;overflow-wrap:anywhere;word-break:break-word;"><span style="font-size:14px;font-weight:600;color:${TEXT_STRONG};">${profileUrl ? renderNameHtml(author.displayName, profileUrl, TEXT_STRONG) : escapeHtml(author.displayName)}</span> <span style="font-size:13px;color:${TEXT_CHROME};padding-left:2px;">${escapeHtml(author.handle)}</span></td>` +
      `</tr></table>${bodyHtml}` +
      `</td></tr></table>`,
    text: body
      ? `${author.displayName} (${author.handle})\n${body.text}`
      : `${author.displayName} (${author.handle})`
  }
}

/** One figure in the fitness stat row. */
export interface EmailStat {
  readonly label: string
  readonly value: string
}

/**
 * The fitness activity summary card: an optional route map over a title row and
 * a row of stats.
 *
 * Everything here comes from the status and its fitness file, so the card says
 * nothing about which service produced the activity — a Strava webhook, a
 * direct .fit upload and a future provider all render identically.
 */
export const statCard = (options: {
  /** Absolute URL of the route image. Omitted for an activity with no GPS. */
  mapImageUrl?: string
  title: string
  /** Right-aligned start time, pre-formatted. */
  timestamp?: string
  stats: readonly EmailStat[]
  /** e.g. "Imported from activity file · morning-run.fit". */
  footnote?: string
}): EmailBlock => {
  const { mapImageUrl, title, timestamp, stats, footnote } = options
  const safeMap = mapImageUrl ? safeUrl(mapImageUrl) : null

  // width but no height: the generated map is 4:3 while the design slot is
  // wider, so a fixed height would letterbox or crop it. Letting the client
  // scale keeps the whole route visible.
  const mapHtml = safeMap
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;table-layout:fixed;margin:0 0 12px;"><tr>` +
      `<td style="border:1px solid ${BORDER};border-radius:${RADIUS_MEDIA};background-color:${MAP_BACKGROUND};">` +
      `<img src="${escapeHtml(safeMap)}" width="512" alt="Route map" style="display:block;width:100%;max-width:512px;height:auto;border:0;border-radius:${RADIUS_MEDIA};">` +
      `</td></tr></table>`
    : ''

  const titleHtml =
    // Fixed layout like the quote's author row: an auto-layout table never
    // shrinks below its min-content width, which pushed the card past the
    // screen edge on narrow phones. With fixed layout the column widths come
    // from the first row's cells, so the title keeps `width:auto` (it takes
    // the remaining space and wraps) and the timestamp gets an explicit 144px.
    // The timestamp is monospace, as the web sets every date: formatStartTime
    // renders "28 Sept 2026, 23:59" (the widest month), 19 characters at
    // 0.6em, about 137px at 12px, so 144px fits it with ~7px slack while long
    // titles keep their room at 600px. The span repeats the face because
    // renderEmail's Outlook rule forces Arial on every td but not on a span.
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;table-layout:fixed;"><tr>` +
    `<td style="font-family:${FONT_STACK};font-size:15px;font-weight:600;color:${TEXT};word-wrap:break-word;overflow-wrap:anywhere;word-break:break-word;">${escapeHtml(title)}</td>` +
    (timestamp
      ? `<td align="right" width="144" style="width:144px;font-family:${MONO_STACK};font-size:12px;color:${TEXT_MUTED};"><span style="font-family:${MONO_STACK};">${escapeHtml(timestamp)}</span></td>`
      : '') +
    `</tr></table>`

  // Explicit equal percentage widths on the cells: with fixed layout the first
  // row's widths decide the columns, so the stats stay equal. Each of three
  // columns is about 65px at a 320px viewport, and an 18px semibold value like
  // 1:02:33 can be wider than that, so the value and label divs break
  // (`overflow-wrap:anywhere`) instead of drawing over the next column.
  const statWidth = stats.length > 0 ? Math.floor(100 / stats.length) : 100
  const statsHtml =
    stats.length > 0
      ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;table-layout:fixed;margin-top:12px;"><tr>` +
        stats
          .map(
            (stat) =>
              `<td width="${statWidth}%" style="font-family:${FONT_STACK};">` +
              `<div style="font-size:12px;color:${TEXT_MUTED};word-wrap:break-word;overflow-wrap:anywhere;">${escapeHtml(stat.label)}</div>` +
              `<div style="font-size:18px;font-weight:600;letter-spacing:-0.01em;color:${TEXT};margin-top:2px;word-wrap:break-word;overflow-wrap:anywhere;">${escapeHtml(stat.value)}</div>` +
              `</td>`
          )
          .join('') +
        `</tr></table>`
      : ''

  const footnoteHtml = footnote
    ? `<div style="margin-top:12px;padding-top:10px;border-top:1px solid ${BORDER};font-family:${FONT_STACK};font-size:12px;color:${TEXT_MUTED};word-wrap:break-word;overflow-wrap:anywhere;word-break:break-word;">${escapeHtml(footnote)}</div>`
    : ''

  const textLines = [
    timestamp ? `${title} (${timestamp})` : title,
    ...stats.map((stat) => `${stat.label}: ${stat.value}`),
    ...(footnote ? [footnote] : [])
  ]

  return {
    html:
      // Fixed layout like the quote's inset: an auto-layout outer table never
      // shrinks below its min-content width, so the card itself would overflow
      // on narrow screens.
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;width:100%;table-layout:fixed;"><tr>` +
      `<td bgcolor="${INSET_BACKGROUND}" style="background-color:${INSET_BACKGROUND};border:1px solid ${BORDER};border-radius:${RADIUS_INSET};padding:16px;">` +
      `${mapHtml}${titleHtml}${statsHtml}${footnoteHtml}` +
      `</td></tr></table>`,
    text: textLines.join('\n')
  }
}
