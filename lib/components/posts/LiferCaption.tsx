'use client'

import Link from 'next/link'
import { FC } from 'react'

import { LiferTag } from '@/lib/components/gallery/LiferTag'
import type { GalleryLifer } from '@/lib/services/gallery/galleryEntities'

const normalize = (text: string) =>
  text
    .normalize('NFC')
    .toLocaleLowerCase('en-US')
    .replace(/[\s.,;:!]+$/u, '')
    .replace(/\s+/gu, ' ')
    .trim()

/**
 * Whether a photo's own caption (its alt text) only says what the Lifer line
 * says: the species' name, its scientific name, or both as the line writes
 * them. The line then stands in for it, so the name is not shown twice.
 */
export const isCaptionOfLifer = (caption: string, lifer: GalleryLifer) => {
  const said = normalize(caption)
  if (!said) return false
  const { name, scientificName } = lifer
  const forms = [
    name,
    scientificName,
    name && scientificName ? `${name} (${scientificName})` : null
  ]
  return forms.some((form) => form !== null && normalize(form) === said)
}

interface Props {
  lifer: GalleryLifer
}

/**
 * The line under a photo that is the first sighting of a species on its
 * author's life list: "Atlantic puffin (Fratercula arctica) [Lifer #1]", the
 * name linking to the species page. Shown on this site only.
 */
export const LiferCaption: FC<Props> = ({ lifer }) => {
  const { name, scientificName, path, number } = lifer
  const label = name ?? scientificName
  if (!label) return null
  return (
    <p
      className="mt-2 flex select-text flex-wrap items-center gap-x-2 gap-y-1 text-sm leading-relaxed text-muted-foreground"
      onClick={(event) => event.stopPropagation()}
    >
      <span className="min-w-0 break-words">
        {path ? (
          <Link
            href={path}
            prefetch={false}
            className="underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            {label}
          </Link>
        ) : (
          label
        )}
        {name && scientificName ? (
          <>
            {' '}
            (<i>{scientificName}</i>)
          </>
        ) : null}
      </span>
      <LiferTag number={number} />
    </p>
  )
}
