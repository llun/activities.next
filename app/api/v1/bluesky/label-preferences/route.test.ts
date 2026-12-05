import { NextRequest } from 'next/server'

import { getBlueskyLabelPrefsForViewer } from '@/lib/services/bluesky/labelPreferences'

import { GET } from './route'

const currentActor = { id: 'actor-a', domain: 'social.example' }
const database = {}
const guardCalls: string[] = []

vi.mock('@/lib/services/guards/AuthenticatedGuard', () => ({
  AuthenticatedGuard:
    (handle: (req: NextRequest, context: unknown) => unknown) =>
    (req: NextRequest, context: object) => {
      guardCalls.push('session')
      return handle(req, { ...context, currentActor, database })
    }
}))
vi.mock('@/lib/config', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getConfig: () => ({ host: 'social.example' })
}))
vi.mock('@/lib/services/bluesky/labelPreferences', () => ({
  getBlueskyLabelPrefsForViewer: vi.fn()
}))

describe('GET /api/v1/bluesky/label-preferences', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    guardCalls.length = 0
  })

  it('answers the signed-in viewer’s label preferences, uncached', async () => {
    const prefs = {
      adultContentEnabled: true,
      global: { nudity: 'warn' },
      moderation: { rude: 'ignore' }
    }
    vi.mocked(getBlueskyLabelPrefsForViewer).mockResolvedValue({
      prefs,
      fallback: false
    } as never)

    const response = await GET(
      new NextRequest(
        'https://social.example/api/v1/bluesky/label-preferences'
      ),
      { params: Promise.resolve({}) }
    )

    expect(guardCalls).toEqual(['session'])
    expect(getBlueskyLabelPrefsForViewer).toHaveBeenCalledWith(
      database,
      currentActor
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    await expect(response.json()).resolves.toEqual({
      prefs,
      fallback: false,
      actorId: currentActor.id
    })
  })
})
