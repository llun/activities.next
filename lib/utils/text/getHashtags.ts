import { readHashtags } from '@/lib/utils/text/convertMarkdownText'
import {
  MAX_HASHTAG_NAME_LENGTH,
  getHashtagUrl,
  normalizeHashtagSearchName
} from '@/lib/utils/text/mastodonHashtag'
import { withWebScheme } from '@/lib/utils/webScheme'

interface ExtractedHashtag {
  name: string
  value: string
}

export const getHashtags = (text: string, host: string): ExtractedHashtag[] => {
  if (!text.includes('#')) return []
  const baseURL = withWebScheme(host)
  const hashtags = new Map<string, ExtractedHashtag>()
  for (const tag of readHashtags(text)) {
    const key = normalizeHashtagSearchName(tag)
    if (hashtags.has(key)) continue
    const url = getHashtagUrl(baseURL, tag)
    hashtags.set(key, {
      name: `#${tag.normalize('NFC')}`,
      // Percent-encoding makes one letter up to 12 characters, so a long name's
      // address may not fit `tags.value`. It is stored without one, and the
      // address is built from the name where it is needed (getMentionFromTag,
      // getHashtagsFromTags).
      value: url.length > MAX_HASHTAG_NAME_LENGTH ? '' : url
    })
  }
  return [...hashtags.values()]
}
