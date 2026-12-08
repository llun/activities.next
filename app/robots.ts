import type { MetadataRoute } from 'next'

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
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
    }
  }
}
