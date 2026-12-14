// Names a session row from the browser's user agent ("Firefox on macOS"), as
// drawn in the design system. A small table on purpose: the page needs a
// readable label, not a full user-agent parser, and it runs on the server so
// the client bundle does not carry it. Order matters: Edge and Opera also
// carry "Chrome", and Chrome carries "Safari".
const BROWSERS: [RegExp, string][] = [
  [/\bEdg(e|A|iOS)?\//, 'Edge'],
  [/\b(OPR|Opera)\//, 'Opera'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\b(Firefox|FxiOS)\//, 'Firefox'],
  [/\b(Chrome|CriOS|Chromium)\//, 'Chrome'],
  [/\bSafari\//, 'Safari']
]

const SYSTEMS: [RegExp, string][] = [
  [/\biPad\b/, 'iPadOS'],
  [/\b(iPhone|iPod)\b/, 'iOS'],
  [/\bAndroid\b/, 'Android'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bWindows\b/, 'Windows'],
  [/\bMac OS X\b|\bMacintosh\b/, 'macOS'],
  [/\bLinux\b/, 'Linux']
]

const match = (value: string, table: [RegExp, string][]) =>
  table.find(([pattern]) => pattern.test(value))?.[1] ?? null

export const UNKNOWN_DEVICE = 'Web session'

export const describeUserAgent = (
  userAgent: string | null | undefined
): string => {
  const value = userAgent?.trim()
  if (!value) return UNKNOWN_DEVICE
  const browser = match(value, BROWSERS)
  const system = match(value, SYSTEMS)
  if (browser && system) return `${browser} on ${system}`
  if (browser) return browser
  if (system) return `Browser on ${system}`
  return UNKNOWN_DEVICE
}
