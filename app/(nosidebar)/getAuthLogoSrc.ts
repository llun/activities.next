import { getVisitedBrandAssetSrc } from '@/lib/services/domains/visitedHost'

/**
 * The brand mark for an auth card. See `getBrandAssetSrc`: an absolute URL on
 * the configured host (ACTIVITIES_HOST) so it resolves against the canonical
 * origin instead of the request host (a root-relative `/logo-nav.png` can be
 * redirected away behind a CDN alias domain), or root-relative in `next dev`
 * and on a paid domain, which never names the configured host.
 */
export const getAuthLogoSrc = (): Promise<string> =>
  getVisitedBrandAssetSrc('/logo-nav.png')
