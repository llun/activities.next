import { isValidElement } from 'react'

import { getBookmarkedStatusesPage } from '@/lib/services/bookmarks/getBookmarkedStatusesPage'

import Page from './page'

const mockGetDatabase = vi.fn()
const mockGetServerAuthSession = vi.fn()
const mockGetActorFromSession = vi.fn()

vi.mock('@/lib/config', () => ({
  getConfig: () => ({ host: 'llun.social', mediaStorage: null })
}))

vi.mock('@/lib/database', () => ({
  getDatabase: () => mockGetDatabase()
}))

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerAuthSession()
}))

vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: (...args: unknown[]) => mockGetActorFromSession(...args)
}))

vi.mock('@/lib/services/bookmarks/getBookmarkedStatusesPage', () => ({
  getBookmarkedStatusesPage: vi.fn()
}))

// The page hands the profile on; its shape is not what these tests are about.
vi.mock('@/lib/types/domain/actor', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/types/domain/actor')>()),
  getActorProfile: (actor: unknown) => actor
}))

const RECIPES = {
  id: 'f-recipes',
  actorId: 'https://llun.social/users/llun',
  name: 'Recipes',
  createdAt: 0,
  updatedAt: 0
}

describe('bookmarks page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetServerAuthSession.mockResolvedValue({ user: { id: 'account-1' } })
    mockGetActorFromSession.mockResolvedValue({ id: RECIPES.actorId })
    vi.mocked(getBookmarkedStatusesPage).mockResolvedValue({
      statuses: [],
      nextMaxBookmarkId: null,
      prevMinBookmarkId: null
    })
  })

  // `folderId`: undefined reads every bookmark, null the unfiled ones.
  it.each([
    [
      "one of the viewer's folders",
      'f-recipes',
      [RECIPES],
      'f-recipes',
      'f-recipes'
    ],
    ['Unfiled', 'none', [RECIPES], 'none', null],
    ['Unfiled while the viewer has no folder', 'none', [], 'all', undefined],
    [
      'a folder the viewer does not have',
      'f-gone',
      [RECIPES],
      'all',
      undefined
    ],
    [
      'a repeated parameter',
      ['f-recipes', 'none'],
      [RECIPES],
      'all',
      undefined
    ],
    ['no parameter', undefined, [RECIPES], 'all', undefined]
  ])(
    'opens the view ?folder= names: %s',
    async (_name, folder, folders, view, folderId) => {
      mockGetDatabase.mockReturnValue({
        getActorSettings: vi.fn().mockResolvedValue(null),
        getBookmarkFolders: vi.fn().mockResolvedValue(folders)
      })

      const element = await Page({ searchParams: Promise.resolve({ folder }) })

      expect(isValidElement(element)).toBe(true)
      expect(
        (element as { props: { initialFolder: string } }).props.initialFolder
      ).toBe(view)
      expect(
        vi.mocked(getBookmarkedStatusesPage).mock.calls[0][0].folderId
      ).toBe(folderId)
    }
  )
})
