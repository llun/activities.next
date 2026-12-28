// The first iOS and iPadOS with Web Push, and only for a Home Screen app.
const FIRST_PUSH_VERSION = [16, 4] as const

// An iPhone, or an iPad on its mobile site, says "CPU iPhone OS 17_2". An iPad
// on the desktop site (its default) claims to be a Mac, whose "Mac OS X 10_15_7"
// says nothing, so Safari's own version (the same number as iPadOS) is read.
const VERSION_PATTERNS = [/\bOS (\d+)_(\d+)/, /\bVersion\/(\d+)\.(\d+)/]

const isPushVersion = (userAgent: string): boolean => {
  const match = VERSION_PATTERNS.map((pattern) =>
    userAgent.match(pattern)
  ).find(Boolean)
  // Another browser on an iPad may name no version; the steps are the best
  // answer there too.
  if (!match) return true
  const major = Number(match[1])
  const minor = Number(match[2])
  const [firstMajor, firstMinor] = FIRST_PUSH_VERSION
  return major > firstMajor || (major === firstMajor && minor >= firstMinor)
}

/**
 * Whether push is missing only because the site is open in a browser tab on an
 * iPhone or iPad: iOS and iPadOS 16.4 and later offer it to a site opened from
 * the Home Screen. Browser only; call it from an effect, never while rendering.
 */
export const needsHomeScreenForPush = (): boolean => {
  const { userAgent, maxTouchPoints } = navigator
  // No Mac has a touch screen, so a "Mac" with touch points is an iPad.
  const isIosDevice =
    /iPhone|iPad|iPod/.test(userAgent) ||
    (/Macintosh/.test(userAgent) && maxTouchPoints > 1)
  if (!isIosDevice || !isPushVersion(userAgent)) return false

  const isInstalled =
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia('(display-mode: standalone)').matches
  return !isInstalled
}
