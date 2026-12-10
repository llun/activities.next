// Dependency-free so the click handler and its tests share one definition of
// "this click opens a profile".

// `/@username@domain`, the `[actor]` profile route. Sub-routes are left
// alone: followers, following and albums have their own route skeletons, and a
// status has none on purpose: opening one dims the pressed row and shows a thin
// progress bar instead (see `[actor]/[status]/loadingBoundary.test.ts`).
const PROFILE_PATH = /^\/@[^/@]+@[^/@]+\/?$/

const decodePathname = (pathname: string): string | null => {
  try {
    return decodeURIComponent(pathname).replace(/\/$/, '')
  } catch {
    return null
  }
}

export const isProfilePathname = (pathname: string): boolean => {
  const decoded = decodePathname(pathname)
  return decoded !== null && PROFILE_PATH.test(decoded)
}

// `/@username@domain/<status>`, the `[actor]/[status]` route. The profile's
// own sub-routes share the shape and are not posts. Split before decoding: a
// remote post with no public id is addressed by its encoded id, whose `%2F`
// must stay inside the one segment.
const PROFILE_SEGMENT = /^@[^/@]+@[^/@]+$/
const PROFILE_SUB_ROUTES = new Set([
  'albums',
  'fitness',
  'followers',
  'following'
])

export const isStatusPathname = (pathname: string): boolean => {
  const segments = pathname.replace(/\/$/, '').split('/')
  if (segments.length !== 3 || segments[0] !== '') return false
  try {
    const profile = decodeURIComponent(segments[1])
    const status = decodeURIComponent(segments[2])
    return (
      PROFILE_SEGMENT.test(profile) &&
      status.length > 0 &&
      !PROFILE_SUB_ROUTES.has(status)
    )
  } catch {
    return false
  }
}

interface ClickLike {
  button: number
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  defaultPrevented: boolean
  target: EventTarget | null
}

interface LocationLike {
  origin: string
  pathname: string
}

/**
 * The `<a href>` a click is about to follow in this tab, or `null` for a
 * modified or non-primary click (new tab/window, download), a click something
 * already cancelled, or a link that opens elsewhere or downloads.
 */
const getSameTabAnchor = (event: ClickLike): HTMLAnchorElement | null => {
  if (event.defaultPrevented || event.button !== 0) return null
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return null
  }

  const target = event.target
  if (!target || typeof (target as Element).closest !== 'function') return null
  const anchor = (target as Element).closest('a')
  if (!anchor || !anchor.hasAttribute('href')) return null
  if (anchor.hasAttribute('download')) return null
  const anchorTarget = anchor.getAttribute('target')
  if (anchorTarget && anchorTarget !== '_self') return null
  return anchor
}

/** Whether a click is a plain same-tab primary click on an `<a href>`. */
export const isSameTabNavigationClick = (event: ClickLike): boolean =>
  getSameTabAnchor(event) !== null

/**
 * The same-origin pathname a plain click on a link is about to navigate this
 * tab to, when it is a page other than the one on screen.
 */
const getSameTabTargetPathname = (
  event: ClickLike,
  location: LocationLike
): string | null => {
  const anchor = getSameTabAnchor(event)
  if (!anchor) return null

  let url: URL
  try {
    url = new URL(anchor.href, location.origin)
  } catch {
    return null
  }
  if (url.origin !== location.origin) return null
  if (decodePathname(url.pathname) === decodePathname(location.pathname)) {
    return null
  }
  return url.pathname
}

/**
 * The profile pathname a click is about to navigate this tab to, or `null`
 * when the click is not a same-tab navigation to a different profile: a
 * modified or non-primary click (new tab/window, download), a link that opens
 * elsewhere, another origin, a non-profile route, or the profile already on
 * screen.
 *
 * Called from a capture-phase listener, so it runs before the link's own
 * handlers: `defaultPrevented` only catches a click something cancelled even
 * earlier. A profile link whose handler cancels the click without navigating
 * would leave the skeleton up until the provider's timeout, so do not build
 * one.
 */
export const getProfileNavigationTarget = (
  event: ClickLike,
  location: LocationLike
): string | null => {
  const pathname = getSameTabTargetPathname(event, location)
  return pathname !== null && isProfilePathname(pathname) ? pathname : null
}

/**
 * The post pathname a click is about to navigate this tab to, or `null`, on
 * the same terms as `getProfileNavigationTarget`. Links to a post from
 * anywhere (feed timestamps, the Fitness calendar, records, gear, files,
 * notifications) get the same pending feedback through it.
 */
export const getStatusNavigationTarget = (
  event: ClickLike,
  location: LocationLike
): string | null => {
  const pathname = getSameTabTargetPathname(event, location)
  return pathname !== null && isStatusPathname(pathname) ? pathname : null
}
