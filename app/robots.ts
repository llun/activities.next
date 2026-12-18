import type { MetadataRoute } from 'next'

import { AI_CRAWLERS } from '@/lib/services/robots/aiCrawlers'
import { getResolvedServerSettings } from '@/lib/services/serverSettings'

// Read on every request: the admin's switch is stored in the database, which a
// prerendered robots.txt would never see.
export const dynamic = 'force-dynamic'

const DISALLOW = [
  '/account',
  '/admin',
  '/api/',
  '/auth/',
  '/authorize_interaction',
  '/bookmarks',
  '/drafts',
  '/favorites',
  '/feeds',
  '/fitness',
  '/gallery',
  '/health',
  '/inbox',
  '/liked',
  '/lists',
  '/messages',
  '/notifications',
  '/oauth/',
  '/saved',
  '/search',
  '/settings',
  '/tags',
  '/users/'
]

// Seconds between requests asked of crawlers known to fetch public pages in
// bursts: AhrefsBot rendered hundreds of post pages a minute in one burst.
const SLOW_CRAWLER_DELAY_SECONDS = 10
const SLOW_CRAWLERS = ['AhrefsBot', 'AhrefsSiteAudit']

export default async function robots(): Promise<MetadataRoute.Robots> {
  const { crawlers } = await getResolvedServerSettings()
  // A crawler follows only the most specific group that names it, so each
  // group repeats the full disallow list, and a blocked AI crawler is never
  // let back in by the groups below.
  return {
    rules: [
      ...(crawlers.allowAi
        ? []
        : [{ userAgent: [...AI_CRAWLERS], disallow: '/' }]),
      ...SLOW_CRAWLERS.map((userAgent) => ({
        userAgent,
        allow: '/',
        disallow: DISALLOW,
        crawlDelay: SLOW_CRAWLER_DELAY_SECONDS
      })),
      { userAgent: '*', allow: '/', disallow: DISALLOW }
    ]
  }
}
