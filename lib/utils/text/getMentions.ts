import { getWebfingerSelf } from '@/lib/activities/getWebfingerSelf'
import { Mention } from '@/lib/types/activitypub'
import { Actor } from '@/lib/types/domain/actor'
import {
  getMention,
  getMentionFromActorID
} from '@/lib/types/domain/actorHelpers'
import { Status } from '@/lib/types/domain/status'
import {
  MENTION_GLOBAL_REGEX,
  MentionMatchGroup
} from '@/lib/utils/text/convertMarkdownText'
import { withSpan } from '@/lib/utils/trace'

interface GetMentionsParams {
  text: string
  currentActor: Actor
  replyStatus: Status | null
}
export const getMentions = async ({
  text,
  currentActor,
  replyStatus
}: GetMentionsParams): Promise<Mention[]> =>
  withSpan(
    'link',
    'getMentions',
    {
      text,
      actorId: currentActor.id,
      replyStatusId: replyStatus?.id
    },
    async () => {
      const mentions = await Promise.all(
        Array.from(text.matchAll(MENTION_GLOBAL_REGEX)).map(async (match) => {
          const mention = match.groups as MentionMatchGroup
          try {
            const userHost = mention.domain ?? currentActor.domain
            const actorId = await getWebfingerSelf({
              account: `${mention.username}@${userHost}`
            })
            if (!actorId) return null

            return Mention.parse({
              type: 'Mention',
              href: actorId,
              name: match[0].trim()
            })
          } catch {
            return null
          }
        })
      )

      // The parent's author is mentioned by default, except on a reply to
      // yourself: Mastodon never mentions the author of the status.
      if (replyStatus && replyStatus.actorId !== currentActor.id) {
        const name = replyStatus.actor
          ? getMention(replyStatus.actor, true)
          : getMentionFromActorID(replyStatus.actorId, true)

        mentions.push({
          type: 'Mention',
          href: replyStatus.actorId,
          name
        })
      }

      const mentionsMap = mentions
        .filter((item): item is Mention => item !== null)
        .reduce(
          (out, item) => {
            out[item.name] = item
            return out
          },
          {} as { [key: string]: Mention }
        )

      return Object.values(mentionsMap)
    }
  )
