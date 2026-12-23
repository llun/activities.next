'use client'

import { useRouter } from 'next/navigation'
import { FC, useState } from 'react'

import { HeldPostRow } from '@/lib/components/drafts/HeldPostRow'
import { Alert } from '@/lib/components/surface/Alert'
import { FramedList, FramedListItem } from '@/lib/components/surface/FramedList'
import { Section } from '@/lib/components/surface/Section'
import type { HeldPost } from '@/lib/types/mastodon/heldPost'

interface Props {
  posts: HeldPost[]
  currentTime: number
}

/** The author's posts that a check kept back, above the drafts. */
export const HeldPostsSection: FC<Props> = ({ posts, currentTime }) => {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  return (
    <Section
      title="Being checked"
      meta={`${posts.length} ${posts.length === 1 ? 'post' : 'posts'}`}
    >
      {error ? <Alert title="Couldn't send the note">{error}</Alert> : null}
      <FramedList>
        {posts.map((post) => (
          <FramedListItem key={post.id}>
            <HeldPostRow
              post={post}
              currentTime={currentTime}
              onChanged={() => router.refresh()}
              onError={setError}
            />
          </FramedListItem>
        ))}
      </FramedList>
    </Section>
  )
}
