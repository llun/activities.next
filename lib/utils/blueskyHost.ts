import { BLUESKY_DOMAIN } from '@/lib/utils/blueskyId'

// Whether a URL is on the Bluesky host. Safe for client code: the composer
// reaches it through storedHtmlToPlainText.
export const isBlueskyHostUrl = (value: string | null | undefined): boolean => {
  if (!value) return false
  try {
    const url = new URL(value)
    return (
      (url.protocol === 'https:' || url.protocol === 'http:') &&
      url.hostname.replace(/\.$/, '') === BLUESKY_DOMAIN
    )
  } catch {
    return false
  }
}
