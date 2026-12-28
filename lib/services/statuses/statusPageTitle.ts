import { profileName } from '@/lib/components/navigation-history/backDestination'
import { getActivityPresentation } from '@/lib/services/fitness-files/activityPresentation'
import { isFitnessAttachment } from '@/lib/types/domain/attachment'
import type { EditableStatus } from '@/lib/types/domain/status'
import { StatusType } from '@/lib/types/domain/statusHelpers'
import { EMOJI_SHORTCODE_REGEX } from '@/lib/utils/text/getEmojiTags'
import { htmlToPlainText } from '@/lib/utils/text/htmlToPlainText'
import { processStatusTextContent } from '@/lib/utils/text/processStatusText'

const MAX_TITLE_WORDS_LENGTH = 60

/**
 * The first words of a text: at most 60 code points (so an emoji is never cut
 * in half), ending at a word. A script written without spaces, or one very long
 * word, is cut where the room ends.
 */
export const getFirstWords = (text: string): string => {
  const normalized = text.replace(/\s+/g, ' ').trim()
  const characters = Array.from(normalized)
  if (characters.length <= MAX_TITLE_WORDS_LENGTH) return normalized

  const room = characters.slice(0, MAX_TITLE_WORDS_LENGTH - 1)
  const lastSpace =
    characters[room.length] === ' ' ? room.length : room.lastIndexOf(' ')
  const cut =
    lastSpace > MAX_TITLE_WORDS_LENGTH / 2 ? room.slice(0, lastSpace) : room
  return `${cut.join('').replace(/(?:[\s,.;:–—-]|\u200d)+$/u, '')}…`
}

const withoutEmojiCodes = (text: string) =>
  text.replaceAll(EMOJI_SHORTCODE_REGEX, ' ')

/** What a post without text is, in a word: its activity, its poll, its media. */
const getContentLabel = (status: EditableStatus): string | null => {
  if (status.type === StatusType.enum.Poll) return 'Poll'
  if (status.fitness?.activityType) {
    return getActivityPresentation(status.fitness.activityType).label
  }

  const media = (status.attachments ?? []).filter(
    (attachment) => !isFitnessAttachment(attachment)
  )
  const isEvery = (prefix: string) =>
    media.every(({ mediaType }) => mediaType.toLowerCase().startsWith(prefix))
  if (media.length === 0) return null
  if (isEvery('image/')) {
    return media.length === 1 ? 'Photo' : `${media.length} photos`
  }
  if (isEvery('video/')) {
    return media.length === 1 ? 'Video' : `${media.length} videos`
  }
  if (isEvery('audio/')) return 'Audio'
  return 'Media'
}

/**
 * The document title of a post's own page: the author's name and the post's
 * first words. Only for a post anyone may read, which the caller has checked.
 * A content warning stands in for the text, and a sensitive post without one
 * says nothing: null keeps the page's neutral title.
 */
export const getStatusPageTitle = ({
  status,
  author,
  host,
  isSensitive
}: {
  status: EditableStatus
  author: { name?: string | null; username: string; domain: string }
  host: string
  isSensitive: boolean
}): string | null => {
  const getText = () => {
    if (status.summary?.trim()) return htmlToPlainText(status.summary)
    if (isSensitive) return null
    return (
      htmlToPlainText(
        processStatusTextContent(
          host,
          status.text ?? '',
          status.tags ?? [],
          status.isLocalActor,
          { convertEmojis: false }
        )
      ) || getContentLabel(status)
    )
  }

  const text = getText()
  const words = text && getFirstWords(withoutEmojiCodes(text))
  return words ? `${profileName(author)}: ${words}` : null
}
