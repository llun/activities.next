import { type PageSearchParams, movedPagePath } from '@/lib/utils/movedPagePath'

export const ALL_MEDIA_PATH = '/gallery/media'

/**
 * The All media address for a set of search params, so
 * `/gallery/recent?category=bird&show=hidden` lands on
 * `/gallery/media?category=bird&show=hidden`.
 */
export const getAllMediaPath = (searchParams: PageSearchParams = {}): string =>
  movedPagePath(ALL_MEDIA_PATH, searchParams)
