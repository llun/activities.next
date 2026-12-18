// How often the stored species suggestions matched the subject the owner
// saved: the figures behind Gallery → Suggestions. Pure: the loader in
// ./getGallerySuggestionAccuracy.ts reads the rows and the owner's confidence
// floor and hands them here.
import type { SavedSubjectSuggestionRow } from '@/lib/database/domains/media/types'
import { SPECIES_OR_LOWER_RANKS } from '@/lib/services/gallery/taxonRanks'
import {
  MEDIA_SUBJECT_CATEGORIES,
  type MediaSubjectCategory,
  type MediaSubjectSuggestions
} from '@/lib/types/database/gallery'

/** The most recent misses the page lists. */
export const SUGGESTION_MISSES_LIMIT = 10

export type SuggestionMissReason =
  'different-species' | 'broader' | 'below-floor'

export interface SuggestionAccuracyGroup {
  category: MediaSubjectCategory
  /** Photos in the group with at least one suggestion: the share's base. */
  photos: number
  topRight: number
  top3Right: number
}

export interface SuggestionAccuracyMiss {
  mediaId: string
  /** Epoch ms: when the photo was taken, else when it was uploaded. */
  takenAt: number
  suggested: {
    name: string
    /** 0–100, rounded as the composer rounds it. */
    confidencePercent: number
  }
  saved: {
    name: string
    /**
     * For a save above species, the level it names ("genus", "family",
     * "group" for a bare "Bird", or "broader" when its rank is not known);
     * null for a species.
     */
    broaderRank: string | null
  }
  reason: SuggestionMissReason
}

export interface SuggestionAccuracyReport {
  /** Photos with stored suggestions and a saved subject (landscapes aside). */
  checked: number
  /** Of those, the ones whose stored suggestions name no candidate. */
  noSuggestion: number
  /**
   * Of those, the ones whose top suggestion or save has only a common name,
   * which cannot be compared (see `canCompareSpecies`).
   */
  uncomparable: number
  /** `checked - noSuggestion - uncomparable`: the base of the two shares. */
  scored: number
  /** The first candidate was the saved species. */
  topRight: number
  /** One of the first three candidates was the saved species. */
  top3Right: number
  /** The owner's confidence floor, in percent. */
  thresholdPercent: number
  /** Groups with at least one scored photo, in `MEDIA_SUBJECT_CATEGORIES` order. */
  groups: SuggestionAccuracyGroup[]
  /** Newest first, at most `SUGGESTION_MISSES_LIMIT`. */
  misses: SuggestionAccuracyMiss[]
}

type Candidate = MediaSubjectSuggestions['candidates'][number]

/** The saved subject and its suggestions, as one row of the report reads them. */
export type SuggestionOutcomeInput = Pick<
  SavedSubjectSuggestionRow,
  | 'id'
  | 'takenAt'
  | 'createdAt'
  | 'subjectName'
  | 'subjectScientificName'
  | 'subjectCategory'
  | 'subjectTaxonKey'
  | 'subjectTaxonRank'
  | 'subjectSuggestions'
>

/** What one photo adds to the report; small, so a long scan keeps no blobs. */
export interface SuggestionOutcome {
  mediaId: string
  takenAt: number
  category: MediaSubjectCategory
  /** False when the stored suggestions name no candidate. */
  suggested: boolean
  /**
   * False when the top suggestion or the save has only a common name, so
   * neither a taxon key nor a scientific name can say whether it was right.
   */
  comparable: boolean
  topRight: boolean
  top3Right: boolean
  miss: SuggestionAccuracyMiss | null
}

/** Rounded and clamped like the composer's `toPercent`. */
export const toConfidencePercent = (confidence: number): number =>
  Number.isFinite(confidence)
    ? Math.round(Math.min(1, Math.max(0, confidence)) * 100)
    : 0

const normalizeName = (value: string | null | undefined): string =>
  (value ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

const normalizeKey = (value: string | null | undefined): string =>
  (value ?? '').trim()

/**
 * The level a saved subject names when it is above species, else null: its
 * resolved GBIF rank when it has one, `'broader'` for a one-word scientific
 * name whose rank is not known yet (a genus or a family alike), or `'group'`
 * for a bare group pick such as "Bird" (no scientific name, no taxon key, the
 * group's own name).
 */
export const getBroaderSaveRank = (
  saved: Pick<
    SuggestionOutcomeInput,
    | 'subjectName'
    | 'subjectScientificName'
    | 'subjectCategory'
    | 'subjectTaxonKey'
    | 'subjectTaxonRank'
  >
): string | null => {
  const rank = saved.subjectTaxonRank?.trim().toUpperCase()
  if (rank) return SPECIES_OR_LOWER_RANKS.has(rank) ? null : rank.toLowerCase()
  const scientificName = toNameWords(saved.subjectScientificName)
  if (scientificName.length > 0) {
    return isAboveSpeciesName(scientificName) ? 'broader' : null
  }
  if (
    !normalizeKey(saved.subjectTaxonKey) &&
    saved.subjectCategory &&
    normalizeName(saved.subjectName) === saved.subjectCategory
  ) {
    return 'group'
  }
  return null
}

// "Turdus sp." names a genus, not a species (compared without the dot).
const OPEN_NAME_MARKERS: ReadonlySet<string> = new Set([
  'sp',
  'spp',
  'spec',
  'indet',
  'gen'
])

// An uncertain identification, or a hybrid sign left between two species (a
// cross, "Passer domesticus × montanus"): the name is only the same species
// when it is the same name.
const QUALIFIER_MARKERS: ReadonlySet<string> = new Set(['cf', 'aff', 'x', '×'])

const HYBRID_SIGNS: ReadonlySet<string> = new Set(['x', '×'])

const SPECIFIC_EPITHET = /^[a-z][a-z-]*$/

// A scientific name's words as written, with a bracketed subgenus or author
// ("Aedes (Stegomyia) aegypti") and trailing punctuation left out. A hybrid
// sign before the genus or the epithet ("× Cupressocyparis", "Mentha x
// piperita", "Mentha ×piperita") is left out too, as GBIF's canonical names
// leave it; one further on (a cross) stays.
const toNameWords = (value: string | null | undefined): string[] => {
  const text = (value ?? '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const words = text
    ? text
        .split(' ')
        .map((word) => word.replace(/[.,;:?!]+$/, ''))
        .filter(Boolean)
    : []
  if (words.length > 0 && HYBRID_SIGNS.has(words[0].toLowerCase())) {
    words.shift()
  }
  if (words.length > 1 && HYBRID_SIGNS.has(words[1].toLowerCase())) {
    words.splice(1, 1)
  }
  for (const index of [0, 1]) {
    const word = words[index]
    if (word && word.length > 1 && word.startsWith('×')) {
      words[index] = word.slice(1)
    }
  }
  return words
}

const toSpeciesWords = (value: string | null | undefined): string[] =>
  toNameWords(value).map((word) => word.toLowerCase())

// A save with no rank names more than a species when its name is one word, an
// open name ("Turdus sp."), or a genus with its author ("Turdus L.",
// "Turdus Linnaeus"): an epithet is never capitalised. "Turdus cf. merula" is
// still a species.
const isAboveSpeciesName = (words: string[]): boolean => {
  if (words.length < 2) return words.length === 1
  const second = words[1]
  const lower = second.toLowerCase()
  if (OPEN_NAME_MARKERS.has(lower)) return true
  if (QUALIFIER_MARKERS.has(lower)) return false
  return /^\p{Lu}/u.test(second)
}

// The species a name stands for: genus and epithet, so a subspecies ("Parus
// major major") or a name with its author compares as its species. A name
// with a qualifier or no plain epithet stays whole.
const speciesOf = (words: string[]): string =>
  words.length >= 2 &&
  SPECIFIC_EPITHET.test(words[1]) &&
  !words.some((word) => QUALIFIER_MARKERS.has(word))
    ? words.slice(0, 2).join(' ')
    : words.join(' ')

const isBelowSpecies = (
  rank: string | null | undefined,
  words: string[]
): boolean => {
  const upper = rank?.trim().toUpperCase()
  return upper
    ? upper !== 'SPECIES' && SPECIES_OR_LOWER_RANKS.has(upper)
    : words.length > 2 && speciesOf(words) !== words.join(' ')
}

type SpeciesCandidate = Pick<Candidate, 'taxonKey' | 'scientificName'> &
  Partial<Pick<Candidate, 'rank'>>
type SpeciesSave = Pick<
  SuggestionOutcomeInput,
  'subjectTaxonKey' | 'subjectScientificName'
> &
  Partial<Pick<SuggestionOutcomeInput, 'subjectTaxonRank'>>

/**
 * Whether a candidate names the saved species: by GBIF taxon key when both
 * have one, else by scientific name (case-insensitive), compared at species
 * level so a subspecies matches its species. Two different keys are two
 * species unless one side is below species (a subspecies has its own key);
 * then the names decide. `'unknown'` when nothing can decide: a suggestion or
 * save with only a common name, or a subspecies key with no name to compare.
 */
export const compareSpecies = (
  candidate: SpeciesCandidate,
  saved: SpeciesSave
): 'same' | 'different' | 'unknown' => {
  const candidateWords = toSpeciesWords(candidate.scientificName)
  const savedWords = toSpeciesWords(saved.subjectScientificName)
  const candidateKey = normalizeKey(candidate.taxonKey)
  const savedKey = normalizeKey(saved.subjectTaxonKey)
  if (candidateKey && savedKey) {
    if (candidateKey === savedKey) return 'same'
    if (
      !isBelowSpecies(candidate.rank, candidateWords) &&
      !isBelowSpecies(saved.subjectTaxonRank, savedWords)
    ) {
      return 'different'
    }
  }
  if (candidateWords.length === 0 || savedWords.length === 0) return 'unknown'
  return speciesOf(candidateWords) === speciesOf(savedWords)
    ? 'same'
    : 'different'
}

export const isSameSpecies = (
  candidate: SpeciesCandidate,
  saved: SpeciesSave
): boolean => compareSpecies(candidate, saved) === 'same'

/** Whether anything can say if the candidate was the saved species. */
export const canCompareSpecies = (
  candidate: SpeciesCandidate,
  saved: SpeciesSave
): boolean => compareSpecies(candidate, saved) !== 'unknown'

/**
 * One photo's outcome, or null when it does not count (a landscape is not a
 * species; stored suggestions that no longer parse are no evidence either
 * way). A top suggestion that is right but under the floor still counts as
 * right in the figures (the model named the species); it is listed as a miss
 * because the composer would not have offered it. When the top suggestion or
 * the save has only a common name, the photo cannot be compared and counts
 * apart, never as right or as a miss.
 */
export const classifySuggestionOutcome = (
  row: SuggestionOutcomeInput,
  thresholdPercent: number
): SuggestionOutcome | null => {
  const category = row.subjectCategory ?? 'other'
  if (category === 'landscape' || !row.subjectSuggestions) return null
  const takenAt = row.takenAt ?? row.createdAt
  const candidates = row.subjectSuggestions.candidates
  const top = candidates[0]
  if (!top) {
    return {
      mediaId: row.id,
      takenAt,
      category,
      suggested: false,
      comparable: false,
      topRight: false,
      top3Right: false,
      miss: null
    }
  }

  const broaderRank = getBroaderSaveRank(row)
  if (broaderRank === null && !canCompareSpecies(top, row)) {
    return {
      mediaId: row.id,
      takenAt,
      category,
      suggested: true,
      comparable: false,
      topRight: false,
      top3Right: false,
      miss: null
    }
  }
  const matches = (candidate: Candidate) =>
    broaderRank === null && isSameSpecies(candidate, row)
  const topRight = matches(top)
  const top3Right = candidates.slice(0, 3).some(matches)
  const confidencePercent = toConfidencePercent(top.confidence)
  const reason: SuggestionMissReason | null = !topRight
    ? broaderRank === null
      ? 'different-species'
      : 'broader'
    : confidencePercent < thresholdPercent
      ? 'below-floor'
      : null

  return {
    mediaId: row.id,
    takenAt,
    category,
    suggested: true,
    comparable: true,
    topRight,
    top3Right,
    miss: reason
      ? {
          mediaId: row.id,
          takenAt,
          suggested: {
            name: top.name || top.scientificName || '',
            confidencePercent
          },
          saved: {
            name: row.subjectName || row.subjectScientificName || '',
            broaderRank
          },
          reason
        }
      : null
  }
}

export const summarizeSuggestionOutcomes = (
  outcomes: Iterable<SuggestionOutcome>,
  thresholdPercent: number
): SuggestionAccuracyReport => {
  const byCategory = new Map<MediaSubjectCategory, SuggestionAccuracyGroup>()
  const misses: SuggestionAccuracyMiss[] = []
  let checked = 0
  let noSuggestion = 0
  let uncomparable = 0
  let topRight = 0
  let top3Right = 0

  for (const outcome of outcomes) {
    checked += 1
    if (!outcome.suggested) {
      noSuggestion += 1
      continue
    }
    if (!outcome.comparable) {
      uncomparable += 1
      continue
    }
    const group = byCategory.get(outcome.category) ?? {
      category: outcome.category,
      photos: 0,
      topRight: 0,
      top3Right: 0
    }
    group.photos += 1
    if (outcome.topRight) {
      group.topRight += 1
      topRight += 1
    }
    if (outcome.top3Right) {
      group.top3Right += 1
      top3Right += 1
    }
    byCategory.set(outcome.category, group)
    if (outcome.miss) misses.push(outcome.miss)
  }

  misses.sort(
    (a, b) => b.takenAt - a.takenAt || Number(b.mediaId) - Number(a.mediaId)
  )

  return {
    checked,
    noSuggestion,
    uncomparable,
    scored: checked - noSuggestion - uncomparable,
    topRight,
    top3Right,
    thresholdPercent,
    groups: MEDIA_SUBJECT_CATEGORIES.flatMap((category) => {
      const group = byCategory.get(category)
      return group ? [group] : []
    }),
    misses: misses.slice(0, SUGGESTION_MISSES_LIMIT)
  }
}

/** The report for rows already read, in one call. */
export const buildSuggestionAccuracyReport = (
  rows: Iterable<SuggestionOutcomeInput>,
  thresholdPercent: number
): SuggestionAccuracyReport => {
  const outcomes: SuggestionOutcome[] = []
  for (const row of rows) {
    const outcome = classifySuggestionOutcome(row, thresholdPercent)
    if (outcome) outcomes.push(outcome)
  }
  return summarizeSuggestionOutcomes(outcomes, thresholdPercent)
}
