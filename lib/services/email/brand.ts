import { buildBaseURL, getBaseURL, getConfig } from '@/lib/config'

/**
 * Whose name an email carries: the visited or recipient domain's identity
 * (`resolveDomainIdentity`). Optional everywhere; without it an email reads
 * as the primary host's, as it always did.
 */
export interface EmailBrand {
  /** The wordmark, the domain's name (Admin › Served domains, else Admin › Server settings). */
  name: string
  /** The domain the email's header, links and copy name. */
  domain: string
  /**
   * Images load from `domain` too. Only a paid domain sets it: its mail never
   * names the server's own address. Any other brand's images come from the
   * configured host, because an alias domain may redirect elsewhere and not
   * serve the `public/` assets.
   */
  servesAssets?: true
}

/** The host the email names: the brand's domain, else the primary host. */
export const brandHost = (brand?: EmailBrand | null): string =>
  brand?.domain || getConfig().host

/** The origin links are built on: the brand's domain, else the primary. */
export const brandBaseURL = (brand?: EmailBrand | null): string =>
  brand?.domain ? buildBaseURL(brand.domain) : getBaseURL()

/** The absolute URL of a `public/` image an email shows. */
export const brandAssetURL = (path: string, brand?: EmailBrand | null) =>
  new URL(
    path,
    brand?.servesAssets ? brandBaseURL(brand) : getBaseURL()
  ).toString()
