import type { AltTextConfig } from '@/lib/config/altText'

// The services that check what an account on a paid plan posts (see
// docs/environment-variables.md → Content Checks). Read from the environment
// on every call, at runtime. A check whose configuration is incomplete is null:
// paid sign-up stays closed until it is set up (lib/services/billing/setup.ts).
// The secrets are kept out of the memoized `Config` object so they cannot be
// logged with the rest of it.
export type ContentChecksConfig = {
  /** Mistral's moderation API, or one with the same request and answer. */
  text: { endpoint: string; apiKey: string; model: string } | null
  /** An OpenAI-compatible vision chat-completions endpoint. */
  image: Pick<AltTextConfig, 'endpoint' | 'apiKey' | 'model'> | null
  /** Looks file hashes up in a list of known illegal files. */
  hash: { endpoint: string; apiKey: string } | null
}

const DEFAULT_TEXT_ENDPOINT = 'https://api.mistral.ai/v1/moderations'
const DEFAULT_TEXT_MODEL = 'mistral-moderation-latest'

const read = (value: string | undefined): string | null => value?.trim() || null

export const getContentChecksConfig = (): ContentChecksConfig => {
  const textKey = read(process.env.ACTIVITIES_CONTENT_CHECK_TEXT_API_KEY)
  const imageEndpoint = read(
    process.env.ACTIVITIES_CONTENT_CHECK_IMAGE_ENDPOINT
  )
  const imageKey = read(process.env.ACTIVITIES_CONTENT_CHECK_IMAGE_API_KEY)
  const imageModel = read(process.env.ACTIVITIES_CONTENT_CHECK_IMAGE_MODEL)
  const hashEndpoint = read(process.env.ACTIVITIES_CONTENT_CHECK_HASH_ENDPOINT)
  const hashKey = read(process.env.ACTIVITIES_CONTENT_CHECK_HASH_API_KEY)
  return {
    text: textKey
      ? {
          endpoint:
            read(process.env.ACTIVITIES_CONTENT_CHECK_TEXT_ENDPOINT) ??
            DEFAULT_TEXT_ENDPOINT,
          apiKey: textKey,
          model:
            read(process.env.ACTIVITIES_CONTENT_CHECK_TEXT_MODEL) ??
            DEFAULT_TEXT_MODEL
        }
      : null,
    image:
      imageEndpoint && imageKey && imageModel
        ? { endpoint: imageEndpoint, apiKey: imageKey, model: imageModel }
        : null,
    hash:
      hashEndpoint && hashKey
        ? { endpoint: hashEndpoint, apiKey: hashKey }
        : null
  }
}
