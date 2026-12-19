import { redirect } from 'next/navigation'

import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getGallerySuggestionAccuracy } from '@/lib/services/gallery/getGallerySuggestionAccuracy'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import { GallerySuggestionsView } from './GallerySuggestionsView'
import Page from './page'

vi.mock('@/lib/database', () => ({
  getDatabase: vi.fn()
}))

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi.fn()
}))

vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: vi.fn()
}))

vi.mock('@/lib/services/gallery/getGallerySuggestionAccuracy', () => ({
  getGallerySuggestionAccuracy: vi.fn()
}))

vi.mock('next/navigation', () => ({
  redirect: vi.fn()
}))

const REPORT = {
  checked: 0,
  noSuggestion: 0,
  uncomparable: 0,
  scored: 0,
  topRight: 0,
  top3Right: 0,
  thresholdPercent: 70,
  groups: [],
  misses: []
}

describe('gallery/suggestions page', () => {
  const database = { name: 'database' }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getDatabase).mockReturnValue(database as never)
    vi.mocked(getServerAuthSession).mockResolvedValue(null)
    vi.mocked(getGallerySuggestionAccuracy).mockResolvedValue(REPORT)
  })

  it('redirects to sign-in when signed out, reading nothing', async () => {
    vi.mocked(getActorFromSession).mockResolvedValue(null)

    await Page({})

    expect(redirect).toHaveBeenCalledWith('/auth/signin')
    expect(getGallerySuggestionAccuracy).not.toHaveBeenCalled()
  })

  it('redirects an actor with no account of its own', async () => {
    vi.mocked(getActorFromSession).mockResolvedValue({
      id: 'https://example.com/users/remote'
    } as never)

    await Page({})

    expect(redirect).toHaveBeenCalledWith('/auth/signin')
    expect(getGallerySuggestionAccuracy).not.toHaveBeenCalled()
  })

  it("reads the signed-in actor's own report and renders it", async () => {
    const actor = {
      id: 'https://example.com/users/me',
      account: { id: 'account-1' }
    }
    vi.mocked(getActorFromSession).mockResolvedValue(actor as never)

    const element = await Page({})

    expect(redirect).not.toHaveBeenCalled()
    expect(getGallerySuggestionAccuracy).toHaveBeenCalledWith({
      database,
      owner: actor
    })
    expect(element).toMatchObject({
      type: GallerySuggestionsView,
      props: { data: REPORT }
    })
  })
})
