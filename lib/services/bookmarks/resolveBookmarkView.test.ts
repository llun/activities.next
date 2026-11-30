import { ALL_BOOKMARKS, UNFILED_BOOKMARK_FOLDER } from './constants'
import { resolveBookmarkView } from './resolveBookmarkView'

const FOLDERS = [{ id: 'f-birding' }, { id: 'f-recipes' }]

describe('resolveBookmarkView', () => {
  it("names one of the viewer's folders", () => {
    expect(resolveBookmarkView('f-recipes', FOLDERS)).toBe('f-recipes')
  })

  it('names Unfiled while the viewer has a folder', () => {
    expect(resolveBookmarkView(UNFILED_BOOKMARK_FOLDER, FOLDERS)).toBe(
      UNFILED_BOOKMARK_FOLDER
    )
  })

  // Without a folder the page has no folder select to lead out of Unfiled.
  it('is All bookmarks for Unfiled while the viewer has no folder', () => {
    expect(resolveBookmarkView(UNFILED_BOOKMARK_FOLDER, [])).toBe(ALL_BOOKMARKS)
  })

  it.each([
    ['a folder the viewer does not have', 'f-gone'],
    ['no parameter', undefined],
    ['a repeated parameter', ['f-recipes', 'f-birding']]
  ])('is All bookmarks for %s', (_name, requested) => {
    expect(resolveBookmarkView(requested, FOLDERS)).toBe(ALL_BOOKMARKS)
  })
})
