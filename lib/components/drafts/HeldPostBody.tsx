import { Film } from 'lucide-react'
import { FC } from 'react'

import type { HeldPost } from '@/lib/types/mastodon/heldPost'

const AUDIENCE: Record<NonNullable<HeldPost['visibility']>, string> = {
  public: 'for everyone',
  unlisted: 'unlisted',
  private: 'for followers',
  direct: 'for the people it mentions'
}

/** "for everyone", or null for a reply that takes the audience of its post. */
export const heldPostAudience = ({ visibility }: HeldPost): string | null =>
  visibility && AUDIENCE[visibility]

/** What a kept-back post says and shows. */
export const HeldPostBody: FC<{ post: HeldPost }> = ({ post }) => {
  const { text, spoiler_text, poll_options, media_attachments } = post
  return (
    <>
      {spoiler_text ? (
        <p className="text-sm font-medium break-words">CW: {spoiler_text}</p>
      ) : null}
      {text ? (
        <p className="text-sm break-words whitespace-pre-wrap">{text}</p>
      ) : media_attachments.length === 0 ? (
        <p className="text-muted-foreground text-sm italic">No text</p>
      ) : null}
      {poll_options.length > 0 ? (
        <ul
          className="list-disc space-y-1 pl-5 text-sm break-words"
          aria-label="Poll choices"
        >
          {poll_options.map((option, index) => (
            <li key={index}>{option}</li>
          ))}
        </ul>
      ) : null}
      {media_attachments.length > 0 ? (
        <ul className="flex flex-wrap gap-2" aria-label="Attachments">
          {media_attachments.map((media) => {
            const label = media.description || 'Attachment without description'
            const src =
              media.preview_url ?? (media.type === 'image' ? media.url : null)
            return (
              <li key={media.id}>
                <a
                  href={media.url ?? undefined}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="bg-muted flex size-20 items-center justify-center overflow-hidden rounded-md border"
                >
                  {src ? (
                    <img
                      src={src}
                      alt={label}
                      className="size-full object-cover"
                    />
                  ) : (
                    <Film
                      aria-label={label}
                      role="img"
                      className="text-muted-foreground size-5"
                    />
                  )}
                </a>
              </li>
            )
          })}
        </ul>
      ) : null}
    </>
  )
}
