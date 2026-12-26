import { BaseNote, getTags } from '@/lib/activities/note'
import { Database } from '@/lib/database/types'
import { isHttpUrl } from '@/lib/utils/isHttpUrl'
import { logger } from '@/lib/utils/logger'
import {
  HASHTAG_INVALID_CHARS_RE,
  isHashtagName,
  matchesHashtagName,
  normalizeHashtagSearchName
} from '@/lib/utils/text/mastodonHashtag'

// Postgres `tags.name` and `tags.value` are varchar(255).
const MAX_TAG_FIELD_LENGTH = 255

/**
 * Hashtag names are stored with their leading `#`. Misskey, Pleroma/Akkoma and
 * others send the bare word, so the prefix is added when it is missing. Like
 * Mastodon's HashtagNormalizer, leading `#` characters are removed first, and
 * so is every character that is not alphabetic, a decimal digit, a Thai mark
 * (U+0E47 to U+0E4E) or a separator (`foo-bar` becomes `foobar`). The name is
 * composed (NFC) before that, so a decomposed `café` keeps its accent and is the
 * same tag as the composed one. Mastodon also validates the folded form: NFKC
 * and lowercase of the raw name, with invalid characters stripped afterwards.
 * Both must have a hashtag's shape (`ŀ` folds to `l·`, which ends in a
 * separator). A name Mastodon would not accept or one too long to store gives
 * ''.
 */
export const normalizeHashtagName = (name: string): string => {
  const raw = name.trim().replace(/^#+/, '').normalize('NFC')
  const bare = raw.replace(HASHTAG_INVALID_CHARS_RE, '')
  if (!isHashtagName(bare)) return ''
  // Mastodon's HashtagNormalizer folds the RAW name (NFKC, lowercase) first and
  // only then strips invalid characters and validates.
  const folded = raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(HASHTAG_INVALID_CHARS_RE, '')
  if (!folded || !matchesHashtagName(folded)) return ''
  return `#${bare}`
}

type PlannedTag = {
  name: string
  value: string
  type: 'emoji' | 'hashtag' | 'mention'
}

/**
 * The tags a remote note carries, validated and de-duplicated, without touching
 * the database. Hashtags that Mastodon would not accept and any tag whose name
 * or value cannot be stored are left out; hashtags are de-duplicated by the key
 * they are stored and counted by.
 */
export const planNoteTags = (note: BaseNote): PlannedTag[] => {
  const seenHashtags = new Set<string>()
  const planned: PlannedTag[] = []
  for (const item of getTags(note)) {
    let tag: PlannedTag
    if (item.type === 'Emoji') {
      tag = { name: item.name, value: item.icon.url, type: 'emoji' }
    } else if (item.type === 'Hashtag') {
      const name = normalizeHashtagName(item.name || '')
      if (!name) continue
      const key = normalizeHashtagSearchName(name)
      if (seenHashtags.has(key)) continue
      seenHashtags.add(key)
      const href = (item.href || '').trim()
      tag = { name, value: isHttpUrl(href) ? href : '', type: 'hashtag' }
    } else {
      tag = { name: item.name || '', value: item.href, type: 'mention' }
    }
    if (
      tag.name.length > MAX_TAG_FIELD_LENGTH ||
      tag.value.length > MAX_TAG_FIELD_LENGTH
    ) {
      continue
    }
    planned.push(tag)
  }
  return planned
}

/**
 * Stores planned tags. One tag that cannot be stored is logged and skipped, and
 * never fails the rest. Returns the hashtag names that were stored, in the
 * order the note lists them: the inserts run concurrently and finish in any
 * order (PostgreSQL's pool does not preserve it), so the result is gathered by
 * position rather than pushed as each insert completes.
 */
export const storePlannedTags = async ({
  database,
  statusId,
  tags
}: {
  database: Database
  statusId: string
  tags: PlannedTag[]
}): Promise<string[]> => {
  const results = await Promise.all(
    tags.map(async (tag): Promise<string | null> => {
      try {
        await database.createTag({
          statusId,
          name: tag.name,
          value: tag.value,
          type: tag.type,
          ...(tag.type === 'hashtag' ? { skipSearchIndex: true } : undefined)
        })
        return tag.type === 'hashtag' ? tag.name : null
      } catch (error) {
        logger.warn({
          message: 'Skipping a remote note tag that could not be stored',
          statusId,
          tagType: tag.type,
          tagName: tag.name,
          error: error instanceof Error ? error.message : String(error)
        })
        return null
      }
    })
  )
  return results.filter((name): name is string => name !== null)
}

/**
 * Stores the emoji, hashtag and mention tags a remote note carries. Invalid
 * hashtags are skipped and one tag that cannot be stored never fails the note
 * (`getTags` already drops tags that are not valid known kinds). Returns the
 * stored hashtag names (with `#`, one per key) so callers
 * can move counters and refresh hashtag search once.
 */
export const persistNoteTags = async ({
  database,
  statusId,
  note
}: {
  database: Database
  statusId: string
  note: BaseNote
}): Promise<string[]> =>
  storePlannedTags({ database, statusId, tags: planNoteTags(note) })
