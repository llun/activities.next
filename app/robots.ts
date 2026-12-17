import type { MetadataRoute } from 'next'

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

export default function robots(): MetadataRoute.Robots {
  // A crawler follows only the most specific group that names it, so each
  // group repeats the full disallow list.
  return {
    rules: [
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
