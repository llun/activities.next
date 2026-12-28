import { NextRequest } from 'next/server'

import { EXPECTED_ACTOR_HEADER } from '@/lib/services/statuses/expectedActor'

import { POST } from './[id]/read/route'
import { DELETE } from './[id]/route'
import { GET } from './route'

const mockCurrentActor = { id: 'https://llun.test/users/llun' }

const mockDatabase = {
  getDirectConversation: vi.fn(),
  getDirectConversations: vi.fn(),
  hideDirectConversation: vi.fn(),
  markDirectConversationRead: vi.fn()
}

vi.mock('@/lib/services/guards/OAuthGuard', () => ({
  OAuthGuardAnyScope:
    (
      _scopes: unknown[],
      handle: (req: NextRequest, context: unknown) => Promise<Response>
    ) =>
    (req: NextRequest, context: { params: Promise<unknown> }) =>
      handle(req, {
        database: mockDatabase,
        currentActor: mockCurrentActor,
        params: context.params
      })
}))

// Conversation ids are plain numbers, so a page left open under another
// profile must not reach whatever this one is signed in as.
describe('Activities-Expected-Actor on /api/v1/conversations', () => {
  it.each([
    ['the list', GET, 'GET'],
    ['marking read', POST, 'POST'],
    ['hiding', DELETE, 'DELETE']
  ])(
    'refuses %s for another profile with 409',
    async (_name, route, method) => {
      const response = await route(
        new NextRequest('https://llun.test/api/v1/conversations', {
          method,
          headers: { [EXPECTED_ACTOR_HEADER]: 'https://llun.test/users/other' }
        }),
        { params: Promise.resolve({ id: '7' }) }
      )

      expect(response.status).toBe(409)
      for (const query of Object.values(mockDatabase)) {
        expect(query).not.toHaveBeenCalled()
      }
    }
  )
})
