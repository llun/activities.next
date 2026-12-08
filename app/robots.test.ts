import robots from './robots'

describe('robots metadata route', () => {
  it('returns valid robots.txt rules allowing public pages and disallowing private/API routes', () => {
    const config = robots()

    expect(config.rules).toBeDefined()
    expect(config.rules).toEqual({
      userAgent: '*',
      allow: '/',
      disallow: [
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
    })
  })
})
