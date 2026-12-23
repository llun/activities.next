import { buildBaseURL, getBaseURL, getConfig } from '@/lib/config'
import type { DomainIdentity } from '@/lib/services/domains/domainIdentity'
import { getVisitedDomainIdentity } from '@/lib/services/domains/domainIdentity'
import { getBrandAssetSrc } from '@/lib/utils/getBrandAssetSrc'

/**
 * The host a page or answer names as "this server". A paid domain never names
 * the server's own address, so there it is the domain itself; everywhere else
 * it is the configured host, as it always was.
 */
export const getNamedHost = (
  identity: Pick<DomainIdentity, 'isPaid' | 'domain'>
): string => (identity.isPaid ? identity.domain : getConfig().host)

/** The origin of `getNamedHost`. */
export const getNamedBaseURL = (
  identity: Pick<DomainIdentity, 'isPaid' | 'domain'>
): string => (identity.isPaid ? buildBaseURL(identity.domain) : getBaseURL())

/** `getNamedHost` for the domain the current page request arrived on. */
export const getVisitedNamedHost = async (): Promise<string> =>
  getNamedHost(await getVisitedDomainIdentity())

/**
 * The `src` for a brand asset on a page: `getBrandAssetSrc`, except on a paid
 * domain, which serves its own copy (root-relative) so the page's source does
 * not name the server's own address.
 */
export const getVisitedBrandAssetSrc = async (path: string): Promise<string> =>
  (await getVisitedDomainIdentity()).isPaid ? path : getBrandAssetSrc(path)
