'use client'

import dynamic from 'next/dynamic'

import { createPreloadable } from '@/lib/components/lazy/createPreloadable'

const loadFitnessStatusDetail = () =>
  import('./FitnessStatusDetail').then((module) => module.FitnessStatusDetail)

// Only fitness posts render this (large) detail view, so other status pages
// never download it. SSR stays on because it is the primary content there.
// There is no loading fallback: a link to a finished activity preloads the
// chunk on hover, focus or press (`preloadFitnessStatusDetail`), so on a
// client-side open it is there by the time the page commits, and a preloaded
// component renders without suspending (see `createPreloadable`).
const DynamicFitnessStatusDetail = dynamic(loadFitnessStatusDetail, {
  loading: () => null
})

const { Component, preload } = createPreloadable(
  loadFitnessStatusDetail,
  DynamicFitnessStatusDetail
)

export const FitnessStatusDetail = Component

export const preloadFitnessStatusDetail = () => {
  void preload()
}
