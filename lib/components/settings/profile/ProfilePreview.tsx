'use client'

import { FC, useEffect, useMemo, useState } from 'react'

import { ProfileCover } from '@/app/(timeline)/[actor]/ProfileCover'
import { ProfileHeaderImage } from '@/app/(timeline)/[actor]/ProfileHeaderImage'
import { previewProfileHtml } from '@/lib/client'
import {
  ActorDisplayName,
  type CustomEmojiTextProps
} from '@/lib/components/actors/ActorDisplayName'
import {
  ProfileHeaderBlock,
  getInitials
} from '@/lib/components/profile/ProfileHeaderBlock'
import { ProfileTabStrip } from '@/lib/components/profile/ProfileTabStrip'
import {
  type ProfileTabContent,
  getAvailableProfileTabs
} from '@/lib/types/domain/profileTabs'
import { escapeHtml } from '@/lib/utils/text/escapeHtml'
import { formatProfileFieldValue } from '@/lib/utils/text/formatProfileFieldValue'

import type { ProfileDraft } from './profileDraft'

interface Props {
  draft: ProfileDraft
  actorId: string
  username: string
  /** `@username@domain`. */
  handle: string
  /** The actor's custom emoji, so the name and links show shortcodes as images. */
  tags?: CustomEmojiTextProps['tags']
  /** What there is behind each optional tab, so the strip matches the profile. */
  tabContent: ProfileTabContent
}

/**
 * The profile header at real size, above the editor's form: the same cover,
 * avatar, name, handle, bio, links and tab strip the profile page draws, from
 * the draft as it is right now. Inert, a picture of the profile and not a
 * second copy of its controls.
 */
export const ProfilePreview: FC<Props> = ({
  draft,
  actorId,
  username,
  handle,
  tags,
  tabContent
}) => {
  const rawFields = useMemo(
    () =>
      draft.fields
        .filter((field) => field.name.trim() && field.value.trim())
        .map((field) => ({
          name: field.name.trim(),
          value: field.value
        })),
    [draft.fields]
  )
  const fallbackFields = useMemo(
    () =>
      rawFields.map((field) => ({
        name: field.name,
        value: formatProfileFieldValue(field.value)
      })),
    [rawFields]
  )
  const fallbackSummary = useMemo(
    () =>
      draft.summary ? escapeHtml(draft.summary).replace(/\n/g, '<br>') : '',
    [draft.summary]
  )

  const previewKey = useMemo(
    () => JSON.stringify({ summary: draft.summary, fields: rawFields }),
    [draft.summary, rawFields]
  )

  const [serverPreview, setServerPreview] = useState<{
    /** Whether the render was for a non-empty bio. */
    summaryFor: boolean
    summaryHtml: string
    /** Rendered field values keyed by the raw value sent. */
    values: Map<string, string>
  } | null>(null)

  useEffect(() => {
    if (!draft.summary && rawFields.length === 0) {
      setServerPreview(null)
      return
    }
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      previewProfileHtml(
        {
          summary: draft.summary,
          fields: rawFields
        },
        controller.signal
      )
        .then((result) => {
          if (!controller.signal.aborted) {
            setServerPreview({
              summaryFor: Boolean(draft.summary),
              summaryHtml: result.summaryHtml,
              values: new Map(
                result.fields.flatMap((field, index) =>
                  rawFields[index] !== undefined
                    ? [[rawFields[index].value, field.value]]
                    : []
                )
              )
            })
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setServerPreview(null)
          }
        })
    }, 300)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [draft.summary, rawFields, previewKey])

  // Keep the last server render while a newer one is pending, so the bio and
  // fields do not flash raw Markdown on every keystroke. The escaped fallback
  // shows only before the first render, for a field not rendered yet, or after
  // a failed request, which clears serverPreview.
  const fields = fallbackFields.map((field, index) => ({
    name: field.name,
    value: serverPreview?.values.get(rawFields[index].value) ?? field.value
  }))
  // A last render made for an empty bio has nothing to keep; a bio the server
  // renders to nothing (only a <script>) stays empty, as on the profile.
  const summaryHtml = draft.summary
    ? serverPreview?.summaryFor
      ? serverPreview.summaryHtml
      : fallbackSummary
    : ''
  const displayName = draft.name.trim() || username
  const tabs = getAvailableProfileTabs({
    tabVisibility: {
      replies: draft.showReplies,
      media: draft.showMedia,
      gallery: draft.showGallery,
      fitness: draft.showFitness
    },
    isInternalAccount: true,
    content: tabContent
  })

  return (
    <div className="space-y-2">
      <p className="text-muted-foreground text-xs">
        Live preview, updates as you type. Other servers see changes after you
        save.
      </p>

      <div
        data-slot="profile-preview"
        // `inert`: a picture of the profile, so its "+N more" button and tabs
        // are neither focusable nor read out as a second set of controls.
        inert
        // From `md` up a bordered card, so it reads as a preview and not as
        // part of the form; below `md` the cover runs full-bleed like the
        // profile on a phone.
        className="md:rounded-lg md:border md:pb-4"
      >
        <ProfileHeaderBlock
          cover={
            <ProfileCover className="md:rounded-b-none">
              <ProfileHeaderImage
                actorId={actorId}
                imageUrl={draft.headerImageUrl}
                mediaType={null}
              />
            </ProfileCover>
          }
          avatarUrl={draft.iconUrl}
          avatarAlt={draft.avatarDescription.trim()}
          initials={getInitials(draft.name, username)}
          nameAs="p"
          name={<ActorDisplayName name={displayName} tags={tags} />}
          handle={<span className="block truncate">{handle}</span>}
          summary={summaryHtml}
          fields={fields}
          tags={tags}
        />

        {tabs.length > 1 ? (
          <div className="pt-3 md:px-4">
            <ProfileTabStrip
              tabs={tabs}
              value="posts"
              onValueChange={() => {}}
            />
          </div>
        ) : null}
      </div>
    </div>
  )
}
