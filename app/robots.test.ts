import { getResolvedServerSettings } from '@/lib/services/serverSettings'

import robots from './robots'

vi.mock('@/lib/services/serverSettings', () => ({
  getResolvedServerSettings: vi.fn()
}))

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

// Mastodon 5.0's default list, in its order.
const AI_CRAWLERS = [
  'AI2Bot',
  'Ai2Bot-Dolma',
  'anthropic-ai',
  'Applebot-Extended',
  'Bytespider',
  'CCBot',
  'ClaudeBot',
  'cohere-ai',
  'cohere-training-data-crawler',
  'Diffbot',
  'FacebookBot',
  'Google-CloudVertexBot',
  'Google-Extended',
  'GPTBot',
  'ImagesiftBot',
  'LinerBot',
  'Meta-ExternalAgent',
  'omgilibot',
  'PanguBot',
  'Scrapy',
  'Webzio-Extended'
]

const SEARCH_ENGINE_RULES = [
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
]

const withAllowAi = (allowAi: boolean) =>
  vi.mocked(getResolvedServerSettings).mockResolvedValue({
    crawlers: { allowAi }
  } as Awaited<ReturnType<typeof getResolvedServerSettings>>)

describe('robots metadata route', () => {
  it('keeps the 21 AI crawlers off every page by default', async () => {
    withAllowAi(false)

    expect((await robots()).rules).toEqual([
      { userAgent: AI_CRAWLERS, disallow: '/' },
      ...SEARCH_ENGINE_RULES
    ])
    expect(AI_CRAWLERS).toHaveLength(21)
  })

  it('lets AI crawlers in like any other crawler once the admin allows them', async () => {
    withAllowAi(true)

    expect((await robots()).rules).toEqual(SEARCH_ENGINE_RULES)
  })
})
