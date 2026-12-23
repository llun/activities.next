'use client'

import { HardDrive } from 'lucide-react'
import { FC } from 'react'

import { DraftsList } from '@/lib/components/drafts/DraftsList'
import { HeldPostsSection } from '@/lib/components/drafts/HeldPostsSection'
import { PageHeader } from '@/lib/components/page-header'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type { HeldPost } from '@/lib/types/mastodon/heldPost'

interface Props {
  host: string
  profile: ActorProfile
  currentTime: number
  isMediaUploadEnabled?: boolean
  /** The author's posts that a content check kept back; none offline. */
  heldPosts?: HeldPost[]
}

export const DraftsPage: FC<Props> = ({
  host,
  profile,
  currentTime,
  isMediaUploadEnabled,
  heldPosts = []
}) => (
  <div className="space-y-6">
    <PageHeader
      title="Drafts"
      description={
        heldPosts.length > 0 ? (
          'Posts you have not finished, and posts that are not out yet.'
        ) : (
          <span className="inline-flex items-center gap-1.5">
            <HardDrive aria-hidden className="size-3.5 shrink-0" />
            Kept on this device
          </span>
        )
      }
    />
    {heldPosts.length > 0 ? (
      <HeldPostsSection posts={heldPosts} currentTime={currentTime} />
    ) : null}
    <DraftsList
      host={host}
      profile={profile}
      currentTime={currentTime}
      isMediaUploadEnabled={isMediaUploadEnabled}
      hideEmpty={heldPosts.length > 0}
    />
  </div>
)
