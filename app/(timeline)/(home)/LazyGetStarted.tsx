'use client'

import dynamic from 'next/dynamic'
import { FC } from 'react'

import { LazyChunkBoundary } from '@/lib/components/posts/lazy-chunk-boundary'

import type { GetStartedProps } from './GetStarted'

// Only a new member's empty Timeline has the list, so it stays out of every
// other first load. SSR stays on, so a full load has it from the start; after a
// client navigation the placeholder holds its box until the chunk arrives.
const GetStarted = dynamic(
  () => import('./GetStarted').then((module) => module.GetStarted),
  {
    loading: () => (
      <div aria-hidden="true" className="skeleton h-[27rem] rounded-lg" />
    )
  }
)

export const LazyGetStarted: FC<GetStartedProps> = (props) => (
  <LazyChunkBoundary>
    <GetStarted {...props} />
  </LazyChunkBoundary>
)
