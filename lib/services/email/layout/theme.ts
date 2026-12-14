// Design tokens for the transactional/notification email skeleton.
//
// Email has no stylesheet and no CSS variables — every value has to be inlined
// literally at the point of use, so these constants are the only place a colour
// or size is written down. The brand, edge, link, muted, inset, border and
// heading values mirror `app/globals.css` tokens (each names its token); the
// remaining neutrals (page, card, body, chrome) are the email design's own
// greys. None is derived: the app's tokens are `hsl()`/`oklch()` and Outlook
// only understands hex, so the values are pinned as hex; `theme.test.ts`
// fails when one drifts from its token.
//
// `BUTTON_BACKGROUND` is `#C25105`, the app's `--primary-fill`
// `hsl(24 95% 39%)`: the orange behind the button label, which the brand
// `#E55F06` gives only 3.52:1 with white. The literal is pinned here rather
// than derived.

export const FONT_STACK =
  "-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"

/**
 * Dates and counts, as the web sets every `<time>` and tabular figure in
 * `font-mono` (docs/architecture.md, Radii). The app's `--font-mono` stack,
 * plus Courier New before the generic `monospace` for Outlook's Word engine.
 * Outlook forces Arial on table cells, so set it on a span inside the cell.
 */
export const MONO_STACK =
  "ui-monospace,SFMono-Regular,'SF Mono',Menlo,Consolas,'Liberation Mono','Courier New',monospace"

/** Outer canvas the 600px column floats on. */
export const PAGE_BACKGROUND = '#f4f4f4'
/** The single card holding the message body. */
export const CARD_BACKGROUND = '#fdfdfd'
/** Inset blocks: quoted posts and the fitness stat card. */
export const INSET_BACKGROUND = '#f5f5f5'
/** Wash behind a route map, visible while the image is blocked or loading. */
export const MAP_BACKGROUND = '#eef1f4'

export const BORDER = '#e5e5e5'
/** Lighter rule used only for the in-card "if you didn't request this" divider. */
export const BORDER_SUBTLE = '#ececec'

/** Headings and stat values. */
export const TEXT = '#0a0a0a'
/** Wordmark and quoted display names — a touch lighter than a heading. */
export const TEXT_STRONG = '#191919'
/** Body copy. */
export const TEXT_BODY = '#404040'
/**
 * In-card secondary copy: labels, fallback URLs, expiry notes. The app's
 * `--muted-foreground` (`hsl(0 0% 43%)`), which clears 4.5:1 on the inset.
 */
export const TEXT_MUTED = '#6e6e6e'
/** Chrome outside the card: host, handles, footer. */
export const TEXT_CHROME = '#8a8a8a'

export const BUTTON_BACKGROUND = '#C25105'
export const BUTTON_TEXT = '#ffffff'
/**
 * The keycap's darker edge, the app's `--primary-edge` (`hsl(24 95% 28%)`):
 * a 1px outline with a 3px bottom, as the web Button draws its 1px
 * `border-primary-edge` plus the 2px inset bottom edge.
 */
export const BUTTON_EDGE = '#8b3a04'

/**
 * A link in card copy, the app's `--primary-text` (`hsl(24 95% 37%)`), the
 * orange the web uses for text links; it clears 4.5:1 on the card and inset.
 */
export const TEXT_LINK = '#b84c05'

/**
 * Hashtag and mention links inside a quoted post, set without an underline. A
 * bare `<a>` would take the mail client's default, `#0000EE`.
 *
 * The design's mid blue, `#0284C7`, reads 3.76:1 on the `#F5F5F5` inset these
 * links sit in, under the 4.5:1 AA floor for body text. This is the same hue
 * and saturation, darkened until it clears the floor with a little margin:
 * 4.81:1 on the inset, 5.15:1 on the card.
 */
export const QUOTE_LINK = '#0272AC'

export const CONTENT_WIDTH = 600

// The app's Edged radii (docs/architecture.md, Radii): panels are square
// (`--radius` 0) and controls carry a 2px corner (`--radius-ctl`): the button
// and the notification type tile (the web's `rounded-md` Badge). Media (the
// route map) is square too.
export const RADIUS_CARD = '0'
export const RADIUS_INSET = '0'
export const RADIUS_CONTROL = '2px'
export const RADIUS_MEDIA = '0'
export const RADIUS_FULL = '9999px'

/** Side of the quoted-actor avatar, in px — one number for width and height. */
export const AVATAR_SIZE = 24

// Monogram fills for the quoted-actor avatar. Picked deterministically from the
// actor's handle so the same person is always the same colour across emails.
// The white initials (`BUTTON_TEXT`) reach 4.5:1 on every fill.
export const MONOGRAM_PALETTE = [
  '#7e22ce',
  '#4f46e5',
  '#c2410c',
  '#0f766e'
] as const
