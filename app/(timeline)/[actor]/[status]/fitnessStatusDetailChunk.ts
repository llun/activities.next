'use client'

import dynamic from 'next/dynamic'
import { createElement } from 'react'

import { createPreloadable } from '@/lib/components/lazy/createPreloadable'
import { SectionSkeleton } from '@/lib/components/surface/SectionSkeleton'
import { SkeletonBar } from '@/lib/components/surface/Skeleton'

const loadFitnessStatusDetail = () =>
  import('./FitnessStatusDetail').then((module) => module.FitnessStatusDetail)

// Only fitness posts render this (large) detail view, so other status pages
// never download it. SSR stays on because it is the primary content there.
// Links to a fitness post preload the chunk on hover, focus or press
// (`StatusDetailLink` in any processing state, or
// `fitnessActivityLinkPreloadProps` on a plain link to a finished activity),
// so on a client-side open it is there by the time the page commits, and a
// preloaded component renders without suspending (see `createPreloadable`).
// The fallback (the title block and the map) only shows when an open came
// through a link that did not preload, or whose preload had not finished.
//
// The `import()` stays inline in the `dynamic()` call (not the shared
// `loadFitnessStatusDetail`): only then does Next's compiler record the chunk
// (`loadableGenerated`), so the server-rendered page preloads it and a direct
// load does not wait for it before hydrating. Both imports share one chunk.
const DynamicFitnessStatusDetail = dynamic(
  () =>
    import('./FitnessStatusDetail').then(
      (module) => module.FitnessStatusDetail
    ),
  {
    loading: () =>
      createElement(
        'div',
        { className: 'space-y-4' },
        createElement(SectionSkeleton, { sections: [] }),
        createElement(SkeletonBar, {
          className: 'aspect-video h-auto w-full rounded-md'
        })
      )
  }
)

const { Component, preload } = createPreloadable(
  loadFitnessStatusDetail,
  DynamicFitnessStatusDetail
)

export const FitnessStatusDetail = Component

export const preloadFitnessStatusDetail = () => {
  void preload()
}

/**
 * Spread on a plain link to a finished activity (a calendar row, a record, a
 * notification) so its view starts loading on hover, focus or press.
 */
export const fitnessActivityLinkPreloadProps = {
  onPointerEnter: preloadFitnessStatusDetail,
  onPointerDown: preloadFitnessStatusDetail,
  onFocus: preloadFitnessStatusDetail
}
