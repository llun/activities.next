/**
 * @vitest-environment jsdom
 */
import { OfflineAppShell } from '@/lib/components/offline/OfflineAppShell'

const viewer = vi.hoisted(() => ({ isLoaded: false }))

vi.mock('@/lib/components/medias-modal/medias-modal', () => {
  viewer.isLoaded = true
  return { MediasModal: () => null }
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/app',
  useSearchParams: () => new URLSearchParams()
}))

describe('OfflineAppShell and the photo viewer', () => {
  // The worker keeps only what `/app` names, so a viewer that waited for a
  // press could not open a photo offline.
  it('has the viewer in its own code, without a press or an idle moment', () => {
    expect(OfflineAppShell).toBeTypeOf('function')
    expect(viewer.isLoaded).toBe(true)
  })
})
