/**
 * @vitest-environment jsdom
 */
import { needsHomeScreenForPush } from './needsHomeScreenForPush'

const iphone = (version: string) =>
  `Mozilla/5.0 (iPhone; CPU iPhone OS ${version} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${version.replace('_', '.')} Mobile/15E148 Safari/604.1`
const macSafari = (version: string) =>
  `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${version} Safari/605.1.15`

const visitWith = ({
  userAgent,
  maxTouchPoints = 5,
  standalone,
  displayModeStandalone = false
}: {
  userAgent: string
  maxTouchPoints?: number
  standalone?: boolean
  displayModeStandalone?: boolean
}) => {
  vi.stubGlobal('navigator', { userAgent, maxTouchPoints, standalone })
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: query === '(display-mode: standalone)' && displayModeStandalone
    }))
  )
}

describe('needsHomeScreenForPush', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([
    ['an iPhone on iOS 16.4', { userAgent: iphone('16_4') }],
    ['an iPhone on a later iOS', { userAgent: iphone('18_0') }],
    [
      'an iPad that reports itself as a Mac',
      { userAgent: macSafari('17.2'), maxTouchPoints: 5 }
    ],
    [
      'another browser on an iPad that names no version',
      {
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Safari/605.1.15'
      }
    ]
  ])('is true in a browser tab on %s', (_name, visit) => {
    visitWith(visit)
    expect(needsHomeScreenForPush()).toBe(true)
  })

  it.each([
    ['an iPhone before iOS 16.4', { userAgent: iphone('16_3') }],
    ['an iPad before iPadOS 16.4', { userAgent: macSafari('15.6') }],
    ['a real Mac', { userAgent: macSafari('17.2'), maxTouchPoints: 0 }],
    [
      'an Android phone',
      {
        userAgent:
          'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
      }
    ],
    [
      'a Home Screen app (navigator.standalone)',
      { userAgent: iphone('17_2'), standalone: true }
    ],
    [
      'a Home Screen app (display mode)',
      { userAgent: macSafari('17.2'), displayModeStandalone: true }
    ]
  ])('is false on %s', (_name, visit) => {
    visitWith(visit)
    expect(needsHomeScreenForPush()).toBe(false)
  })
})
