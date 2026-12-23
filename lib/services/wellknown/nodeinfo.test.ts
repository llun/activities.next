import { getConfig } from '@/lib/config'
import { getDatabase } from '@/lib/database'
import { logger } from '@/lib/utils/logger'

import { buildNodeInfo20, buildNodeInfo21, getNodeInfo20 } from './nodeinfo'

const DEFAULT_CONFIG = {
  host: 'test.example.com',
  serviceName: 'Test Service',
  serviceDescription: 'Test description'
}

vi.mock('@/lib/config', () => ({
  getConfig: vi.fn(),
  getBaseURL: vi.fn().mockReturnValue('https://test.example.com')
}))

vi.mock('@/lib/database', () => ({
  getDatabase: vi.fn()
}))

vi.mock('@/lib/utils/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() }
}))

const mockedGetConfig = getConfig as jest.MockedFunction<typeof getConfig>
const mockedGetDatabase = getDatabase as jest.MockedFunction<typeof getDatabase>

beforeEach(() => {
  vi.clearAllMocks()
  mockedGetConfig.mockReturnValue(
    DEFAULT_CONFIG as unknown as ReturnType<typeof getConfig>
  )
})

// Admin › Server settings' name and description, which name the node.
const INSTANCE_SETTINGS = [
  { key: 'instance.name', value: 'Test Service', createdAt: 0, updatedAt: 0 },
  {
    key: 'instance.description',
    value: 'Test description',
    createdAt: 0,
    updatedAt: 0
  }
]

const STATS = {
  totalUsers: 7,
  activeMonth: 2,
  activeHalfyear: 5,
  localPosts: 99
}

describe('getNodeInfo20', () => {
  it('falls back to host when serviceName is a blank string', () => {
    mockedGetConfig.mockReturnValue({
      ...DEFAULT_CONFIG,
      serviceName: ''
    } as unknown as ReturnType<typeof getConfig>)

    expect(getNodeInfo20(STATS).metadata.nodeName).toBe('test.example.com')
  })

  it('uses serviceName when it is set', () => {
    expect(getNodeInfo20(STATS).metadata.nodeName).toBe('Test Service')
  })

  it('names the node after the given domain identity', () => {
    expect(
      getNodeInfo20(STATS, {
        identity: {
          domain: 'run.example',
          name: 'Run Club',
          description: 'Running together'
        }
      }).metadata
    ).toEqual({ nodeName: 'Run Club', nodeDescription: 'Running together' })
    expect(
      getNodeInfo20(STATS, {
        identity: { domain: 'run.example', name: '', description: '' }
      }).metadata
    ).toEqual({ nodeName: 'run.example', nodeDescription: '' })
  })
})

describe('buildNodeInfo20', () => {
  it('returns null and logs when the database is unavailable', async () => {
    mockedGetDatabase.mockReturnValue(null)

    expect(await buildNodeInfo20()).toBeNull()
    expect(logger.error).toHaveBeenCalledWith(
      'NodeInfo 2.0 requested but the database is unavailable'
    )
  })

  it('builds the document from database stats', async () => {
    const getNodeInfoStats = vi.fn().mockResolvedValue(STATS)
    mockedGetDatabase.mockReturnValue({
      getPaidDomainNames: async () => [],
      getNodeInfoStats,
      getAllServerSettings: vi.fn().mockResolvedValue(INSTANCE_SETTINGS)
    } as unknown as ReturnType<typeof getDatabase>)

    const nodeInfo = await buildNodeInfo20()

    expect(getNodeInfoStats).toHaveBeenCalledTimes(1)
    expect(nodeInfo).toMatchObject({
      version: '2.0',
      usage: {
        users: { total: 7, activeMonth: 2, activeHalfyear: 5 },
        localPosts: 99,
        localComments: 0
      },
      metadata: {
        nodeName: 'Test Service',
        nodeDescription: 'Test description'
      }
    })
  })

  it('returns null when the stats query throws', async () => {
    mockedGetDatabase.mockReturnValue({
      getPaidDomainNames: async () => [],
      getNodeInfoStats: vi.fn().mockRejectedValue(new Error('db down'))
    } as unknown as ReturnType<typeof getDatabase>)

    expect(await buildNodeInfo20()).toBeNull()
  })
})

describe('buildNodeInfo21', () => {
  it('returns null and logs when the database is unavailable', async () => {
    mockedGetDatabase.mockReturnValue(null)

    expect(await buildNodeInfo21()).toBeNull()
    expect(logger.error).toHaveBeenCalledWith(
      'NodeInfo 2.1 requested but the database is unavailable'
    )
  })

  it('builds the document from database stats', async () => {
    const getNodeInfoStats = vi.fn().mockResolvedValue(STATS)
    mockedGetDatabase.mockReturnValue({
      getPaidDomainNames: async () => [],
      getNodeInfoStats,
      getAllServerSettings: vi.fn().mockResolvedValue(INSTANCE_SETTINGS)
    } as unknown as ReturnType<typeof getDatabase>)

    const nodeInfo = await buildNodeInfo21()

    expect(getNodeInfoStats).toHaveBeenCalledTimes(1)
    expect(nodeInfo).toMatchObject({
      version: '2.1',
      usage: {
        users: { total: 7, activeMonth: 2, activeHalfyear: 5 },
        localPosts: 99,
        localComments: 0
      },
      metadata: {
        nodeName: 'Test Service',
        nodeDescription: 'Test description'
      }
    })
  })

  it('returns null when the stats query throws', async () => {
    mockedGetDatabase.mockReturnValue({
      getPaidDomainNames: async () => [],
      getNodeInfoStats: vi.fn().mockRejectedValue(new Error('db down'))
    } as unknown as ReturnType<typeof getDatabase>)

    expect(await buildNodeInfo21()).toBeNull()
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      'Failed to build NodeInfo 2.1 document'
    )
  })
})

// `openRegistrations` reflects the resolved `registrations.open` server
// setting — the same value `/api/v1/instance` reports — instead of a
// hard-coded `false`, in both schema versions.
describe.each([
  { version: '2.0', build: buildNodeInfo20 },
  { version: '2.1', build: buildNodeInfo21 }
])('NodeInfo $version openRegistrations', ({ build }) => {
  it.each([
    { description: 'registrations are open', open: true },
    { description: 'registrations are closed', open: false }
  ])('is $open when $description', async ({ open }) => {
    mockedGetDatabase.mockReturnValue({
      getPaidDomainNames: async () => [],
      getNodeInfoStats: vi.fn().mockResolvedValue(STATS),
      getAllServerSettings: vi
        .fn()
        .mockResolvedValue([{ key: 'registrations.open', value: open }])
    } as unknown as ReturnType<typeof getDatabase>)

    expect((await build())?.openRegistrations).toBe(open)
  })
})
