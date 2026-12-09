'use client'

import { FC, useMemo } from 'react'

import { cleanClassName } from '@/lib/utils/text/cleanClassName'

interface Props {
  /** Pre-sanitized HTML (with custom emojis already resolved on the server). */
  summary?: string | null
}

export const Bio: FC<Props> = ({ summary }) => {
  const bio = useMemo(() => cleanClassName(summary || ''), [summary])
  return (
    <div className="mt-4 text-sm leading-relaxed break-words [&_a]:text-(color:--link-color) [&_a]:underline [&_a]:underline-offset-2 [&_a:hover]:text-(color:--link-color-hover) [&_p]:mb-4 last:[&_p]:mb-0">
      {bio}
    </div>
  )
}
