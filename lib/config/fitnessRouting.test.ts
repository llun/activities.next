import { PHASE_PRODUCTION_BUILD } from 'next/dist/shared/lib/constants'

import { logger } from '@/lib/utils/logger'

import { getFitnessRoutingConfig } from './fitnessRouting'

vi.mock('@/lib/utils/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }
}))

const KEYS = [
  'ACTIVITIES_FITNESS_ROUTING_ENDPOINT',
  'ACTIVITIES_FITNESS_ROUTING_API_KEY',
  'NEXT_PHASE'
]

describe('getFitnessRoutingConfig', () => {
  const originalEnv = process.env

  beforeEach(() => {
    process.env = { ...originalEnv }
    for (const key of KEYS) delete process.env[key]
    vi.mocked(logger.warn).mockClear()
  })

  afterAll(() => {
    process.env = originalEnv
  })

  it('is off when nothing is set', () => {
    expect(getFitnessRoutingConfig().fitnessRouting).toEqual({
      endpoint: null,
      apiKey: null
    })
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('treats a blank endpoint as unset without a warning', () => {
    process.env.ACTIVITIES_FITNESS_ROUTING_ENDPOINT = '   '
    expect(getFitnessRoutingConfig().fitnessRouting.endpoint).toBeNull()
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('keeps the path and drops trailing slashes', () => {
    process.env.ACTIVITIES_FITNESS_ROUTING_ENDPOINT =
      ' https://routing.example.com/valhalla/// '
    expect(getFitnessRoutingConfig().fitnessRouting.endpoint).toBe(
      'https://routing.example.com/valhalla'
    )
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('normalises the host and keeps the path of the route action', () => {
    process.env.ACTIVITIES_FITNESS_ROUTING_ENDPOINT =
      'HTTPS://Routing.Example.com/route/v1'
    expect(getFitnessRoutingConfig().fitnessRouting.endpoint).toBe(
      'https://routing.example.com/route/v1'
    )
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it.each([
    ['http://routing.example.com'],
    ['https://user:pass@routing.example.com'],
    ['https://routing.example.com/?token=1'],
    ['https://routing.example.com/#frag'],
    ['https://routing.example.com/route?'],
    ['https://routing.example.com/route#'],
    ['not a url']
  ])('is off with one warning for %s', (value) => {
    process.env.ACTIVITIES_FITNESS_ROUTING_ENDPOINT = value
    process.env.ACTIVITIES_FITNESS_ROUTING_API_KEY = 'key'

    expect(getFitnessRoutingConfig().fitnessRouting).toEqual({
      endpoint: null,
      apiKey: null
    })
    expect(logger.warn).toHaveBeenCalledTimes(1)
    expect(vi.mocked(logger.warn).mock.calls[0][0]).toMatchObject({
      message: expect.stringContaining('ACTIVITIES_FITNESS_ROUTING_ENDPOINT')
    })
  })

  it('does not warn during the production build phase', () => {
    process.env.NEXT_PHASE = PHASE_PRODUCTION_BUILD
    process.env.ACTIVITIES_FITNESS_ROUTING_ENDPOINT = 'http://10.0.0.1'

    expect(() => getFitnessRoutingConfig()).not.toThrow()
    expect(getFitnessRoutingConfig().fitnessRouting.endpoint).toBeNull()
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('trims the API key', () => {
    process.env.ACTIVITIES_FITNESS_ROUTING_ENDPOINT = 'https://r.example.com'
    process.env.ACTIVITIES_FITNESS_ROUTING_API_KEY = '  secret  '
    expect(getFitnessRoutingConfig().fitnessRouting.apiKey).toBe('secret')
  })

  it('treats a blank API key as unset', () => {
    process.env.ACTIVITIES_FITNESS_ROUTING_ENDPOINT = 'https://r.example.com'
    process.env.ACTIVITIES_FITNESS_ROUTING_API_KEY = '  '
    expect(getFitnessRoutingConfig().fitnessRouting.apiKey).toBeNull()
  })

  it('ignores the API key without an endpoint', () => {
    process.env.ACTIVITIES_FITNESS_ROUTING_API_KEY = 'secret'
    expect(getFitnessRoutingConfig().fitnessRouting.apiKey).toBeNull()
  })
})
