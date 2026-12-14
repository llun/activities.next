import type { Config } from '@/lib/config'
import { MediaStorageType } from '@/lib/config/mediaStorage'

export interface SystemService {
  name: string
  on: boolean
  /** One line: what it runs on, or what is missing while it is off. */
  hint: string
}

const EMAIL_PROVIDERS: Record<string, string> = {
  smtp: 'SMTP',
  resend: 'Resend',
  ses: 'Amazon SES'
}

const STORAGE_KINDS: Record<string, string> = {
  [MediaStorageType.LocalFile]: 'Files on this server',
  [MediaStorageType.ObjectStorage]: 'Object storage',
  [MediaStorageType.S3Storage]: 'S3 storage'
}

const QUEUE_KINDS: Record<string, string> = {
  database: 'the database',
  qstash: 'QStash',
  cloudtasks: 'Cloud Tasks'
}

const SEARCH_PROVIDERS: Record<string, string> = {
  openai: 'an OpenAI-compatible embeddings service',
  gemini: 'Gemini embeddings'
}

// What the server knows about each service it can use: only whether it is set
// up and the kind of provider, never an address, key or variable name.
// `semanticReady`: the database can serve semantic search (pgvector and its
// tables), which configuring a provider alone does not make so.
export const getSystemServices = (
  config: Config,
  { semanticReady = false }: { semanticReady?: boolean } = {}
): SystemService[] => [
  {
    name: 'Push notifications',
    on: Boolean(config.push),
    hint: config.push
      ? 'Browsers can get notifications.'
      : 'Not configured, so nobody gets browser notifications.'
  },
  {
    name: 'Email',
    on: Boolean(config.email),
    hint: config.email
      ? `Sent with ${EMAIL_PROVIDERS[config.email.type] ?? config.email.type}.`
      : 'Not configured, so no account or notification emails are sent.'
  },
  {
    name: 'Media storage',
    on: Boolean(config.mediaStorage),
    hint: config.mediaStorage
      ? `${STORAGE_KINDS[config.mediaStorage.type] ?? config.mediaStorage.type}.`
      : 'Not configured, so media can’t be uploaded.'
  },
  {
    name: 'Job queue',
    on: Boolean(config.queue),
    hint: config.queue
      ? `Background jobs run through ${QUEUE_KINDS[config.queue.type] ?? config.queue.type}.`
      : 'Not configured, so jobs run while each request waits.'
  },
  {
    name: 'Semantic search',
    on: Boolean(config.searchEmbeddings) && semanticReady,
    hint: !config.searchEmbeddings
      ? 'Not configured: search matches words only.'
      : semanticReady
        ? `Posts are matched by meaning with ${SEARCH_PROVIDERS[config.searchEmbeddings.provider] ?? config.searchEmbeddings.provider}.`
        : 'Configured, but the database is not set up for it (PostgreSQL with pgvector, then yarn search:semantic:setup), so search matches words only.'
  }
]
