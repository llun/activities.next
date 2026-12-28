import { getListPageOfOwnedPage } from './ownedPage'

describe('getListPageOfOwnedPage', () => {
  it.each([
    ['/feeds/9f0c', '/feeds'],
    ['/feeds/9f0c/edit', '/feeds'],
    ['/feeds/9f0c/', '/feeds'],
    ['/gallery/albums/a1', '/gallery/albums'],
    ['/gallery/gear/g1', '/gallery/gear'],
    ['/gallery/subjects/sci%3Aalcedo%20atthis', '/gallery'],
    ['/fitness/gear/g1', '/fitness/gear'],
    ['/fitness/routes/r1', '/fitness/routes'],
    ['/fitness/routes/r1/edit', '/fitness/routes']
  ])('sends %s to %s', (pathname, list) => {
    expect(getListPageOfOwnedPage(pathname)).toBe(list)
  })

  it.each([
    '/',
    '/feeds',
    '/feeds/',
    '/feeds/new',
    '/fitness/routes/new',
    '/gallery/albums',
    '/gallery/life-list',
    '/fitness/records',
    '/saved',
    '/drafts',
    '/settings/profile',
    '/feedsomething/x',
    '/@river@llun.test',
    '/@river@llun.test/albums/a1'
  ])('reloads %s in place', (pathname) => {
    expect(getListPageOfOwnedPage(pathname)).toBeNull()
  })
})
