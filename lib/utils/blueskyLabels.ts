import { isRecord } from '@/lib/utils/typeGuards'

// Bluesky Moderation's labeler, the only one whose labels count here (with the
// author's own self-labels). Its DID is `BSKY_LABELER_DID` in atproto's
// packages/api/src/const.ts and the creator of moderation.bsky.app's
// app.bsky.labeler.service record.
export const BLUESKY_MODERATION_DID = 'did:plc:ar7c4by46qjdydhdevvrndac'
export const BLUESKY_MODERATION_NAME = 'Bluesky Moderation'

export type BlueskyLabelVisibility = 'hide' | 'warn' | 'ignore'

type LabelDefinition = {
  name: string
  // What a warning covers: the post's media, the whole post, or nothing (an
  // informational label, which only ever hides).
  blurs: 'media' | 'content' | 'none'
  defaultSetting: BlueskyLabelVisibility
  // Hidden while the viewer has adult content off.
  adult: boolean
  // The viewer's preferences cannot change it.
  configurable: boolean
  // Global labels only: an author may set it on their own post or account.
  selfLabel: boolean
  // Applies to signed-out viewers only.
  unauthed?: boolean
}

// atproto's global labels (packages/api/definitions/labels.json); `gore` is
// the old name of `graphic-media`.
const GLOBAL_LABELS: Record<string, LabelDefinition> = {
  '!hide': {
    name: 'Hidden by moderators',
    blurs: 'content',
    defaultSetting: 'hide',
    adult: false,
    configurable: false,
    selfLabel: false
  },
  '!warn': {
    name: 'Content warning',
    blurs: 'content',
    defaultSetting: 'warn',
    adult: false,
    configurable: false,
    selfLabel: false
  },
  '!no-unauthenticated': {
    name: 'Sign-in required',
    blurs: 'content',
    defaultSetting: 'hide',
    adult: false,
    configurable: false,
    selfLabel: true,
    unauthed: true
  },
  porn: {
    name: 'Adult content',
    blurs: 'media',
    defaultSetting: 'hide',
    adult: true,
    configurable: true,
    selfLabel: true
  },
  sexual: {
    name: 'Sexually suggestive',
    blurs: 'media',
    defaultSetting: 'warn',
    adult: true,
    configurable: true,
    selfLabel: true
  },
  nudity: {
    name: 'Nudity',
    blurs: 'media',
    defaultSetting: 'ignore',
    adult: false,
    configurable: true,
    selfLabel: true
  },
  'graphic-media': {
    name: 'Graphic media',
    blurs: 'media',
    defaultSetting: 'warn',
    adult: true,
    configurable: true,
    selfLabel: true
  }
}

const moderationLabel = (
  name: string,
  blurs: LabelDefinition['blurs'],
  defaultSetting: BlueskyLabelVisibility,
  adult = false
): LabelDefinition => ({
  name,
  blurs,
  defaultSetting,
  adult,
  configurable: true,
  selfLabel: false
})

// Bluesky Moderation's own labels, from its app.bsky.labeler.service record's
// labelValueDefinitions (identifier, English name, blurs, defaultSetting,
// adultOnly).
const MODERATION_LABELS: Record<string, LabelDefinition> = {
  spam: moderationLabel('Spam', 'content', 'hide'),
  impersonation: moderationLabel('Impersonation', 'none', 'hide'),
  scam: moderationLabel('Scam', 'content', 'hide'),
  intolerant: moderationLabel('Intolerance', 'content', 'warn'),
  'self-harm': moderationLabel('Self-Harm', 'content', 'warn', true),
  security: moderationLabel('Security Concerns', 'content', 'hide'),
  misleading: moderationLabel('Misleading', 'content', 'warn'),
  threat: moderationLabel('Threats', 'content', 'hide', true),
  'unsafe-link': moderationLabel('Unsafe link', 'content', 'hide'),
  illicit: moderationLabel('Illicit', 'content', 'hide'),
  misinformation: moderationLabel('Misinformation', 'content', 'warn'),
  rumor: moderationLabel('Unconfirmed', 'none', 'warn'),
  rude: moderationLabel('Rude', 'content', 'hide'),
  extremist: moderationLabel('Extremist', 'content', 'hide', true),
  sensitive: moderationLabel('Sensitive', 'content', 'warn', true),
  'engagement-farming': moderationLabel(
    'Engagement Farming',
    'content',
    'hide'
  ),
  inauthentic: moderationLabel('Inauthentic Account', 'content', 'hide'),
  'sexual-figurative': moderationLabel(
    'Sexually Suggestive (Cartoon)',
    'media',
    'ignore',
    true
  )
}

const LABEL_ALIASES: Record<string, string> = { gore: 'graphic-media' }

const labelDefinition = (value: string) => {
  const name = Object.hasOwn(LABEL_ALIASES, value)
    ? LABEL_ALIASES[value]
    : value
  return Object.hasOwn(GLOBAL_LABELS, name)
    ? { id: name, global: true, def: GLOBAL_LABELS[name] }
    : Object.hasOwn(MODERATION_LABELS, name)
      ? { id: name, global: false, def: MODERATION_LABELS[name] }
      : null
}

/** A label stored with a Bluesky post: who set it, and until when. */
export type BlueskyLabel = {
  val: string
  src: 'moderation' | 'author'
  // Epoch ms; absent when the label does not expire.
  exp?: number
}

export const isBlueskyLabel = (value: unknown): value is BlueskyLabel => {
  if (!isRecord(value)) return false
  if (typeof value.val !== 'string') return false
  if (value.src !== 'moderation' && value.src !== 'author') return false
  if (
    value.exp !== undefined &&
    (typeof value.exp !== 'number' || !Number.isFinite(value.exp))
  ) {
    return false
  }
  return true
}

// Bounds what one stored post can carry.
export const MAX_BLUESKY_LABELS = 32

/**
 * The labels of an AppView post view that count here: Bluesky Moderation's
 * and the author's own, on the post, plus the account labels that atproto
 * applies to every post of the account. Negations and expired labels are
 * dropped, as are values this server does not know and self-labels an author
 * may not set.
 */
export const parseBlueskyPostLabels = (
  view: unknown,
  now = Date.now()
): BlueskyLabel[] => {
  if (!isRecord(view)) return []
  const author = isRecord(view.author) ? view.author : {}
  const authorDid = typeof author.did === 'string' ? author.did : null
  const record = isRecord(view.record) ? view.record : {}
  const recordSelfLabels =
    isRecord(record.labels) && Array.isArray(record.labels.values)
      ? record.labels.values.map((label) =>
          isRecord(label) ? { ...label, src: authorDid } : label
        )
      : []
  // As atproto: profile-record labels and account media labels only blur the
  // avatar and banner (not done here), so they never reach the posts.
  const accountLabels = (Array.isArray(author.labels) ? author.labels : [])
    .filter(
      (label) =>
        isRecord(label) &&
        (label.uri === authorDid || label.val === '!no-unauthenticated')
    )
    .filter((label) => {
      const known =
        typeof label.val === 'string' ? labelDefinition(label.val) : null
      return known?.def.blurs !== 'media'
    })
  const candidates = [
    ...(Array.isArray(view.labels) ? view.labels : []),
    ...accountLabels,
    ...recordSelfLabels
  ]
  const labels = new Map<string, BlueskyLabel>()
  for (const label of candidates) {
    if (labels.size >= MAX_BLUESKY_LABELS) break
    if (!isRecord(label) || label.neg === true) continue
    if (typeof label.val !== 'string') continue
    const known = labelDefinition(label.val)
    if (!known) continue
    const src =
      label.src === BLUESKY_MODERATION_DID
        ? 'moderation'
        : authorDid && label.src === authorDid
          ? 'author'
          : null
    if (!src || (src === 'author' && !known.def.selfLabel)) continue
    const expMs =
      typeof label.exp === 'string' ? Date.parse(label.exp) : undefined
    if (label.exp !== undefined && !Number.isFinite(expMs)) continue
    if (expMs !== undefined && expMs <= now) continue
    const key = `${src}:${known.id}`
    const previous = labels.get(key)
    // The same label twice (on the post and the account) lasts the longer.
    if (
      previous &&
      (previous.exp === undefined ||
        (expMs !== undefined && expMs <= previous.exp))
    )
      continue
    labels.set(key, {
      val: known.id,
      src,
      ...(expMs !== undefined ? { exp: expMs } : {})
    })
  }
  return [...labels.values()]
}

/** A viewer's Bluesky label preferences (app.bsky.actor.getPreferences). */
export type BlueskyLabelPrefs = {
  adultContentEnabled: boolean
  // Preferences for atproto's global labels.
  global: Record<string, BlueskyLabelVisibility>
  // Preferences set for Bluesky Moderation's own labels.
  moderation: Record<string, BlueskyLabelVisibility>
}

// What Bluesky applies for a viewer with no preferences, or signed out.
export const DEFAULT_BLUESKY_LABEL_PREFS: BlueskyLabelPrefs = {
  adultContentEnabled: false,
  global: {},
  moderation: {}
}

const isVisibilityValue = (value: unknown): value is BlueskyLabelVisibility =>
  value === 'hide' || value === 'warn' || value === 'ignore'

const isVisibilityRecord = (
  value: unknown
): value is Record<string, BlueskyLabelVisibility> => {
  if (!isRecord(value)) return false
  for (const entry of Object.values(value)) {
    if (!isVisibilityValue(entry)) return false
  }
  return true
}

// Validates a label preferences answer from the API or the session cache.
export const isBlueskyLabelPrefs = (
  value: unknown
): value is BlueskyLabelPrefs =>
  isRecord(value) &&
  typeof value.adultContentEnabled === 'boolean' &&
  isVisibilityRecord(value.global) &&
  isVisibilityRecord(value.moderation)

const ADULT_CONTENT_PREF = 'app.bsky.actor.defs#adultContentPref'
const CONTENT_LABEL_PREF = 'app.bsky.actor.defs#contentLabelPref'
// Labels renamed since older apps saved their preferences.
const LEGACY_LABEL_PREFS: Record<string, string> = {
  nsfw: 'porn',
  suggestive: 'sexual',
  gore: 'graphic-media'
}

const parseVisibility = (value: unknown): BlueskyLabelVisibility | null =>
  value === 'hide' || value === 'warn' || value === 'ignore'
    ? value
    : value === 'show'
      ? 'ignore'
      : null

/** The label preferences in a getPreferences answer; defaults for the rest. */
export const parseBlueskyLabelPrefs = (answer: unknown): BlueskyLabelPrefs => {
  const prefs: BlueskyLabelPrefs = {
    adultContentEnabled: false,
    global: {},
    moderation: {}
  }
  const preferences =
    isRecord(answer) && Array.isArray(answer.preferences)
      ? answer.preferences
      : []
  for (const pref of preferences) {
    if (!isRecord(pref)) continue
    if (pref.$type === ADULT_CONTENT_PREF) {
      prefs.adultContentEnabled = pref.enabled === true
    } else if (pref.$type === CONTENT_LABEL_PREF) {
      const visibility = parseVisibility(pref.visibility)
      if (!visibility || typeof pref.label !== 'string') continue
      const label = Object.hasOwn(LEGACY_LABEL_PREFS, pref.label)
        ? LEGACY_LABEL_PREFS[pref.label]
        : pref.label
      if (pref.labelerDid === undefined) {
        if (Object.hasOwn(GLOBAL_LABELS, label)) {
          prefs.global[label] = visibility
        }
      } else if (
        pref.labelerDid === BLUESKY_MODERATION_DID &&
        Object.hasOwn(MODERATION_LABELS, label)
      ) {
        prefs.moderation[label] = visibility
      }
    }
  }
  return prefs
}

export type BlueskyLabelDecision =
  | { action: 'hide' }
  | { action: 'media'; label: string; labeledBy: string }
  | {
      action: 'warn'
      label: string
      labeledBy: string
      // A media label as well: its cover stays on after the warning's Show.
      media?: { label: string; labeledBy: string }
    }

const labeledBy = (label: BlueskyLabel) =>
  label.src === 'author' ? 'the author' : BLUESKY_MODERATION_NAME

const visibilityFor = (
  id: string,
  global: boolean,
  def: LabelDefinition,
  prefs: BlueskyLabelPrefs
): BlueskyLabelVisibility => {
  if (!def.configurable) return def.defaultSetting
  if (def.adult && !prefs.adultContentEnabled) return 'hide'
  const own = global ? prefs.global[id] : prefs.moderation[id]
  return own ?? def.defaultSetting
}

/**
 * What a post's labels do for this viewer, as atproto's moderation decides it:
 * hide the post, put it behind a warning (`warn`), cover its media (`media`),
 * or nothing (null). The strongest wins: hide, then a whole-post warning, then
 * a media cover. Expired labels are skipped.
 */
export const decideBlueskyLabels = (
  labels: BlueskyLabel[] | undefined,
  prefs: BlueskyLabelPrefs,
  { signedIn, now = Date.now() }: { signedIn: boolean; now?: number }
): BlueskyLabelDecision | null => {
  let warn: { label: string; labeledBy: string } | null = null
  let media: { label: string; labeledBy: string } | null = null
  for (const label of labels ?? []) {
    if (label.exp !== undefined && label.exp <= now) continue
    const known = labelDefinition(label.val)
    if (!known) continue
    const { id, global, def } = known
    if (label.src === 'author' && !def.selfLabel) continue
    if (def.unauthed && signedIn) continue
    const visibility = visibilityFor(id, global, def, prefs)
    if (visibility === 'ignore') continue
    if (visibility === 'hide') return { action: 'hide' }
    if (def.blurs === 'content' && !warn) {
      warn = { label: def.name, labeledBy: labeledBy(label) }
    } else if (def.blurs === 'media' && !media) {
      media = { label: def.name, labeledBy: labeledBy(label) }
    }
  }
  if (warn) return { action: 'warn', ...warn, ...(media ? { media } : null) }
  return media ? { action: 'media', ...media } : null
}
