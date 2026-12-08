import { permanentRedirect } from 'next/navigation'

import Page from './page'

vi.mock('next/navigation', () => ({
  permanentRedirect: vi.fn(() => {
    throw new Error('NEXT_REDIRECT')
  })
}))

describe('/bookmarks', () => {
  beforeEach(() => {
    vi.mocked(permanentRedirect).mockClear()
  })

  it('permanently redirects to /saved', async () => {
    await expect(Page({ searchParams: Promise.resolve({}) })).rejects.toThrow(
      'NEXT_REDIRECT'
    )
    expect(permanentRedirect).toHaveBeenCalledWith('/saved')
  })

  it('keeps the query string', async () => {
    await expect(
      Page({ searchParams: Promise.resolve({ folder: 'f1' }) })
    ).rejects.toThrow('NEXT_REDIRECT')
    expect(permanentRedirect).toHaveBeenCalledWith('/saved?folder=f1')
  })
})
