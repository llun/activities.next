import { permanentRedirect } from 'next/navigation'

import Page from './page'

vi.mock('next/navigation', () => ({
  permanentRedirect: vi.fn(() => {
    throw new Error('NEXT_REDIRECT')
  })
}))

describe('/favorites', () => {
  beforeEach(() => {
    vi.mocked(permanentRedirect).mockClear()
  })

  it('permanently redirects to /liked', async () => {
    await expect(Page({ searchParams: Promise.resolve({}) })).rejects.toThrow(
      'NEXT_REDIRECT'
    )
    expect(permanentRedirect).toHaveBeenCalledWith('/liked')
  })

  it('keeps the query string', async () => {
    await expect(
      Page({ searchParams: Promise.resolve({ max_id: 'f1' }) })
    ).rejects.toThrow('NEXT_REDIRECT')
    expect(permanentRedirect).toHaveBeenCalledWith('/liked?max_id=f1')
  })
})
