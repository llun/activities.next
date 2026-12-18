// The languages a post can be declared in and Settings' posting language can
// be set to: every ISO 639-1 code, named by the platform's `Intl.DisplayNames`
// (no bundled name table). Dependency-free, so the composer and the Settings
// page share it.
//
// Names come from the runtime's ICU data, which differs between engines. A
// server-rendered list (Settings) is built on the server and passed down as a
// prop so the browser never renders different option text; the composer's
// list only renders after a click, so it is built in the browser.

// prettier-ignore
export const ISO_639_1_CODES = [
  'aa', 'ab', 'ae', 'af', 'ak', 'am', 'an', 'ar', 'as', 'av', 'ay', 'az',
  'ba', 'be', 'bg', 'bi', 'bm', 'bn', 'bo', 'br', 'bs', 'ca', 'ce', 'ch',
  'co', 'cr', 'cs', 'cu', 'cv', 'cy', 'da', 'de', 'dv', 'dz', 'ee', 'el',
  'en', 'eo', 'es', 'et', 'eu', 'fa', 'ff', 'fi', 'fj', 'fo', 'fr', 'fy',
  'ga', 'gd', 'gl', 'gn', 'gu', 'gv', 'ha', 'he', 'hi', 'ho', 'hr', 'ht',
  'hu', 'hy', 'hz', 'ia', 'id', 'ie', 'ig', 'ii', 'ik', 'io', 'is', 'it',
  'iu', 'ja', 'jv', 'ka', 'kg', 'ki', 'kj', 'kk', 'kl', 'km', 'kn', 'ko',
  'kr', 'ks', 'ku', 'kv', 'kw', 'ky', 'la', 'lb', 'lg', 'li', 'ln', 'lo',
  'lt', 'lu', 'lv', 'mg', 'mh', 'mi', 'mk', 'ml', 'mn', 'mr', 'ms', 'mt',
  'my', 'na', 'nb', 'nd', 'ne', 'ng', 'nl', 'nn', 'no', 'nr', 'nv', 'ny',
  'oc', 'oj', 'om', 'or', 'os', 'pa', 'pi', 'pl', 'ps', 'pt', 'qu', 'rm',
  'rn', 'ro', 'ru', 'rw', 'sa', 'sc', 'sd', 'se', 'sg', 'si', 'sk', 'sl',
  'sm', 'sn', 'so', 'sq', 'sr', 'ss', 'st', 'su', 'sv', 'sw', 'ta', 'te',
  'tg', 'th', 'ti', 'tk', 'tl', 'tn', 'to', 'tr', 'ts', 'tt', 'tw', 'ty',
  'ug', 'uk', 'ur', 'uz', 've', 'vi', 'vo', 'wa', 'wo', 'xh', 'yi', 'yo',
  'za', 'zh', 'zu'
] as const

// The interface is in English, so names are too.
const DISPLAY_LOCALE = 'en'

export interface LanguageOption {
  /** The code as stored and sent (`en`, `pt-BR`, `zh_TW`). */
  value: string
  /** The English name ("German"), or the code when the runtime has none. */
  label: string
  /** The language's own name ("Deutsch"), when it differs from `label`. */
  nativeLabel?: string
}

// Stored codes may use `_` (`zh_TW`); Intl wants BCP 47 hyphens.
const toLanguageTag = (code: string) => code.trim().replace(/_/g, '-')

const nameIn = (locale: string, code: string): string | undefined => {
  try {
    const name = new Intl.DisplayNames([locale], {
      type: 'language',
      fallback: 'none'
    }).of(toLanguageTag(code))
    return name && name.toLowerCase() !== code.toLowerCase() ? name : undefined
  } catch {
    return undefined
  }
}

/** The English name of a language code, or the code itself. */
export const getLanguageName = (code: string): string =>
  nameIn(DISPLAY_LOCALE, code) ?? code

export const getLanguageOption = (code: string): LanguageOption => {
  const label = getLanguageName(code)
  const native = nameIn(toLanguageTag(code), code)
  return {
    value: code,
    label,
    ...(native && native !== label ? { nativeLabel: native } : {})
  }
}

/**
 * Every ISO 639-1 language, sorted by English name. `include` adds a code the
 * list lacks (a stored `zh-TW` or `fil`) at the top, so a select or picker
 * never shows it blank or rewrites it on save.
 */
export const getLanguageOptions = (
  include?: string | null
): LanguageOption[] => {
  const options = ISO_639_1_CODES.map((code) => getLanguageOption(code)).sort(
    (a, b) => a.label.localeCompare(b.label, DISPLAY_LOCALE)
  )
  const extra = include?.trim()
  if (extra && !options.some((option) => option.value === extra)) {
    return [getLanguageOption(extra), ...options]
  }
  return options
}

/** "German — Deutsch", or the name alone when the two read the same. */
export const formatLanguageOptionLabel = (option: LanguageOption): string =>
  option.nativeLabel ? `${option.label} — ${option.nativeLabel}` : option.label

const fold = (value: string) =>
  value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()

/** Matches the query against the code, the English name and the own name. */
export const matchesLanguageQuery = (
  option: LanguageOption,
  query: string
): boolean => {
  const needle = fold(query.trim())
  if (!needle) return true
  return [option.value, option.label, option.nativeLabel ?? ''].some((text) =>
    fold(text).includes(needle)
  )
}
