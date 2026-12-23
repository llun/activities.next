import { getContentChecksConfig } from './contentChecks'

describe('getContentChecksConfig', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('has no check by default', () => {
    expect(getContentChecksConfig()).toEqual({
      text: null,
      image: null,
      hash: null
    })
  })

  it('needs only a key for the text check', () => {
    vi.stubEnv('ACTIVITIES_CONTENT_CHECK_TEXT_API_KEY', ' key ')
    expect(getContentChecksConfig().text).toEqual({
      endpoint: 'https://api.mistral.ai/v1/moderations',
      apiKey: 'key',
      model: 'mistral-moderation-latest'
    })
    vi.stubEnv('ACTIVITIES_CONTENT_CHECK_TEXT_ENDPOINT', 'https://text.test')
    vi.stubEnv('ACTIVITIES_CONTENT_CHECK_TEXT_MODEL', 'other')
    expect(getContentChecksConfig().text).toMatchObject({
      endpoint: 'https://text.test',
      model: 'other'
    })
  })

  it('counts a check with a missing or blank value as not configured', () => {
    vi.stubEnv('ACTIVITIES_CONTENT_CHECK_IMAGE_ENDPOINT', 'https://image.test')
    vi.stubEnv('ACTIVITIES_CONTENT_CHECK_IMAGE_API_KEY', 'key')
    vi.stubEnv('ACTIVITIES_CONTENT_CHECK_IMAGE_MODEL', '  ')
    vi.stubEnv('ACTIVITIES_CONTENT_CHECK_HASH_ENDPOINT', 'https://hash.test')
    expect(getContentChecksConfig()).toMatchObject({ image: null, hash: null })
    vi.stubEnv('ACTIVITIES_CONTENT_CHECK_IMAGE_MODEL', 'vision')
    vi.stubEnv('ACTIVITIES_CONTENT_CHECK_HASH_API_KEY', 'key')
    expect(getContentChecksConfig()).toMatchObject({
      image: { model: 'vision' },
      hash: { apiKey: 'key' }
    })
  })
})
