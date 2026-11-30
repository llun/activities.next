import { ALL_BOOKMARKS, UNFILED_BOOKMARK_FOLDER } from './constants'

/**
 * The view a `?folder=` names, for the Bookmarks page (server) and its client
 * timeline alike: Unfiled, one of the viewer's folders, or All bookmarks for
 * anything else (a folder that is gone or someone else's, a repeated
 * parameter). Unfiled needs a folder: without one the page has no folder
 * select to lead out of it.
 */
export const resolveBookmarkView = (
  requested: string | string[] | undefined,
  folders: { id: string }[]
) => {
  if (typeof requested !== 'string') return ALL_BOOKMARKS
  const isView =
    requested === UNFILED_BOOKMARK_FOLDER
      ? folders.length > 0
      : folders.some((folder) => folder.id === requested)
  return isView ? requested : ALL_BOOKMARKS
}
