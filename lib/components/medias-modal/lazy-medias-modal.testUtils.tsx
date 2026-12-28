import { useState } from 'react'

import type { Attachment } from '@/lib/types/domain/attachment'

import { MediasModal } from './lazy-medias-modal'

const photo = (id: string): Attachment => ({
  id,
  actorId: 'https://activities.local/users/llun',
  statusId: 'https://activities.local/users/llun/statuses/1',
  type: 'Document',
  mediaType: 'image/jpeg',
  url: `https://activities.local/media/${id}.jpg`,
  name: `Photo ${id}`,
  createdAt: 1,
  updatedAt: 1
})

const medias = [photo('1'), photo('2')]

/** A page whose buttons open the viewer on the first and the second photo. */
export const PhotoPage = () => {
  const [index, setIndex] = useState<number | null>(null)
  return (
    <>
      <button onClick={() => setIndex(0)}>Open photo 1</button>
      <button onClick={() => setIndex(1)}>Open photo 2</button>
      <MediasModal
        medias={index === null ? null : medias}
        initialSelection={index ?? 0}
        onClosed={() => setIndex(null)}
      />
    </>
  )
}
