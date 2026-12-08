import { permanentRedirect } from 'next/navigation'

import Page from './page'

vi.mock('next/navigation', () => ({
  permanentRedirect: vi.fn(() => {
    throw new Error('NEXT_REDIRECT')
  })
}))

const visit = (path: string[] | undefined, query = {}) =>
  Page({
    params: Promise.resolve(path ? { path } : {}),
    searchParams: Promise.resolve(query)
  })

describe('/lists', () => {
  beforeEach(() => {
    vi.mocked(permanentRedirect).mockClear()
  })

  it.each([
    [undefined, '/feeds'],
    [['new'], '/feeds/new'],
    [['42'], '/feeds/42'],
    [['42', 'edit'], '/feeds/42/edit'],
    [['a b'], '/feeds/a%20b'],
    [['a%20b'], '/feeds/a%20b'],
    [['100%'], '/feeds/100%25']
  ])('moves %j to %s', async (path, to) => {
    await expect(visit(path)).rejects.toThrow('NEXT_REDIRECT')
    expect(permanentRedirect).toHaveBeenCalledWith(to)
  })

  it('keeps the query string', async () => {
    await expect(visit(['42'], { max_id: '9' })).rejects.toThrow(
      'NEXT_REDIRECT'
    )
    expect(permanentRedirect).toHaveBeenCalledWith('/feeds/42?max_id=9')
  })
})
