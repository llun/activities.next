import { getPdsConfig, getPdsSessionKeys } from '@/lib/config/blueskyPds'
import type { Database } from '@/lib/database/types'
import { isPdsClientSignInEnabled } from '@/lib/services/pds/hostingPolicy'
import { normalizeServedDomainChoice } from '@/lib/utils/host'

/**
 * Whether atproto OAuth is served for `domain`: its PDS is enabled, the
 * domain's `oauth` flag is on, members may sign in from Bluesky apps
 * (`isPdsClientSignInEnabled`), and the instance has session keys to sign
 * access tokens with. Every OAuth endpoint and every OAuth access token is
 * refused unless this holds.
 */
export const isPdsOAuthEnabled = async (
  database: Database,
  domain: string
): Promise<boolean> => {
  const normalized = normalizeServedDomainChoice(domain)
  const entry = normalized ? getPdsConfig()?.[normalized] : undefined
  if (!normalized || !entry?.enabled || !entry.oauth) return false
  if (!getPdsSessionKeys()) return false
  return isPdsClientSignInEnabled(database, normalized)
}

/** The OAuth issuer of `domain`'s PDS: `https://<pds hostname>`, or null. */
export const getPdsOAuthIssuer = (domain: string): string | null => {
  const normalized = normalizeServedDomainChoice(domain)
  const entry = normalized ? getPdsConfig()?.[normalized] : undefined
  return entry ? `https://${entry.hostname}` : null
}
