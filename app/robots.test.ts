import robots from './robots'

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

describe('robots metadata route', () => {
  it('allows public pages and disallows private/API routes for every crawler', () => {
    const config = robots()

    expect(config.rules).toEqual([
      {
        userAgent: 'AhrefsBot',
        allow: '/',
        disallow: DISALLOW,
        crawlDelay: 10
      },
      {
        userAgent: 'AhrefsSiteAudit',
        allow: '/',
        disallow: DISALLOW,
        crawlDelay: 10
      },
      { userAgent: '*', allow: '/', disallow: DISALLOW }
    ])
  })
})
