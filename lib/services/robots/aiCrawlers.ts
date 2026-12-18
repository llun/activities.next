// The AI-training crawlers Mastodon 5.0's default robots.txt keeps off the
// whole server. Admin > Server settings > Crawlers and robots.txt lets them
// back in (`crawlers.allowAi`, off by default).
export const AI_CRAWLERS: readonly string[] = [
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
