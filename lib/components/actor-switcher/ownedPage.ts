// A page about one thing of one profile (`/feeds/<id>`, a planned route, ...)
// is a 404 for every other profile, those of the same account included: its
// lookup is scoped to the signed-in profile. After a switch such a page has
// nothing to reload, so the switch opens the list it belongs to instead.

// The lists whose entries are pages of their own. `new` is the form beside
// them, which any profile can open.
const OWNED_LISTS = [
  '/feeds',
  '/gallery/albums',
  '/gallery/gear',
  '/fitness/gear',
  '/fitness/routes'
]
const NEW_ENTRY = 'new'

/**
 * The list page to open after switching profile on `pathname`, or null when
 * the page is there for every profile and can be reloaded.
 */
export const getListPageOfOwnedPage = (pathname: string): string | null => {
  const path = `${pathname.replace(/\/+$/, '')}/`
  // A subject of the gallery has no index of its own: the gallery's first page
  // lists them.
  if (path.startsWith('/gallery/subjects/') && path !== '/gallery/subjects/') {
    return '/gallery'
  }
  const list = OWNED_LISTS.find((href) => path.startsWith(`${href}/`))
  if (!list) return null
  const entry = path.slice(list.length + 1).split('/')[0]
  return entry && entry !== NEW_ENTRY ? list : null
}

/**
 * Loads the page again for the profile just switched to. Always a full
 * navigation: the new profile is read from the cookie.
 */
export const reloadAsSwitchedProfile = () => {
  const list = getListPageOfOwnedPage(window.location.pathname)
  if (list) window.location.assign(list)
  else window.location.reload()
}
