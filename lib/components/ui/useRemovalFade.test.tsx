/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, render, screen } from '@testing-library/react'
import { ReactNode, Ref, StrictMode, createRef } from 'react'

import { DayDetailsSheet } from '@/lib/components/fitness/calendar/DayDetailsSheet'
import { MediasModal } from '@/lib/components/medias-modal/medias-modal'
import { Dialog, DialogContent, DialogTitle } from '@/lib/components/ui/dialog'
import { DateKey, parseDateKey } from '@/lib/fitness/calendar/localDay'

import { useRemovalFade } from './useRemovalFade'

const settle = () => act(async () => {})

// jsdom runs no animations: every element has one that ends when told to.
let endAnimations: () => void
let animations: Animation[]
let reducedMotion = false

beforeEach(() => {
  reducedMotion = false
  const finished = new Promise<void>((resolve) => {
    endAnimations = resolve
  })
  animations = [{ finished } as unknown as Animation]
  Element.prototype.getAnimations = () => animations
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: reducedMotion && query.includes('prefers-reduced-motion'),
    addEventListener: () => {},
    removeEventListener: () => {}
  }))
})

afterEach(async () => {
  endAnimations()
  await settle()
  Reflect.deleteProperty(Element.prototype, 'getAnimations')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const closing = () =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-state="closed"]'))

const dialog = (open = true) => (
  <Dialog open={open}>
    <DialogContent aria-describedby={undefined}>
      <DialogTitle>Edit</DialogTitle>
    </DialogContent>
  </Dialog>
)

const overlays: [string, ReactNode, number][] = [
  ['a dialog and its scrim', dialog(), 2],
  [
    'the photo viewer',
    <MediasModal
      key="viewer"
      medias={[
        {
          id: 'attachment-1',
          actorId: 'https://activities.local/users/anna',
          statusId: 'https://activities.local/users/anna/statuses/1',
          type: 'Document',
          mediaType: 'image/jpeg',
          url: 'https://activities.local/media/1.jpg',
          name: '',
          createdAt: 0,
          updatedAt: 0
        }
      ]}
      initialSelection={0}
      onClosed={() => {}}
    />,
    1
  ],
  [
    'the day sheet',
    <DayDetailsSheet
      key="sheet"
      date={parseDateKey('2026-10-01') as DateKey}
      timeZone="UTC"
      totals={null}
      activities={[]}
      loading={false}
      loadingMore={false}
      error={false}
      hasMore={false}
      onRetry={() => {}}
      onLoadMore={() => {}}
      onClose={() => {}}
    />,
    1
  ]
]

describe('useRemovalFade', () => {
  it.each(overlays)(
    'fades %s out as an inert picture when its parent removes it',
    async (_name, overlay, count) => {
      const view = render(<StrictMode>{overlay}</StrictMode>)
      await settle()
      expect(closing()).toHaveLength(0)

      view.rerender(<StrictMode>{null}</StrictMode>)
      await settle()
      expect(closing()).toHaveLength(count)
      for (const node of closing()) {
        expect(node.inert).toBe(true)
        expect(node).not.toHaveAttribute('role')
      }
      // Closed for real already: the page behind is free.
      expect(document.body.style.overflow).toBe('')
      expect(document.body.style.pointerEvents).toBe('')

      endAnimations()
      await settle()
      expect(closing()).toHaveLength(0)
    }
  )

  it.each(overlays)(
    'removes %s at once under reduced motion',
    async (_name, overlay) => {
      reducedMotion = true
      const view = render(overlay)
      view.rerender(null)
      await settle()
      expect(closing()).toHaveLength(0)
    }
  )

  it('adds nothing after a dialog closed through its open prop', async () => {
    const view = render(dialog())
    view.rerender(dialog(false))
    await settle()
    expect(screen.queryByText('Edit')).not.toBeInTheDocument()
  })

  it('adds nothing in a hidden tab', async () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    const view = render(dialog())
    view.rerender(null)
    await settle()
    expect(closing()).toHaveLength(0)
  })

  describe('on a plain element', () => {
    const Panel = ({ target }: { target?: Ref<HTMLDivElement> }) => (
      <div ref={useRemovalFade(target)} data-state="open" role="region">
        <video />
      </div>
    )

    it('keeps the scroll position and stops what is playing', async () => {
      const pause = vi
        .spyOn(HTMLMediaElement.prototype, 'pause')
        .mockImplementation(() => {})
      const view = render(<Panel />)
      const video = screen.getByRole('region').querySelector('video')!
      video.scrollTop = 40
      view.rerender(null)
      // What a browser does to an element that leaves the page.
      video.scrollTop = 0
      await settle()
      expect(closing()).toHaveLength(1)
      expect(video.scrollTop).toBe(40)
      expect(pause.mock.contexts).toEqual([video])
    })

    it('goes at once when it has no closing animation', async () => {
      animations = []
      const view = render(<Panel />)
      view.rerender(null)
      await settle()
      expect(closing()).toHaveLength(0)
    })

    it('stays gone when what held it went too', async () => {
      const view = render(
        <div>
          <Panel />
        </div>
      )
      const panel = screen.getByRole('region')
      view.rerender(null)
      await settle()
      expect(panel.isConnected).toBe(false)
      expect(panel).toHaveAttribute('data-state', 'open')
    })

    it('serves an object ref and a ref that returns a cleanup', () => {
      const object = createRef<HTMLDivElement>()
      const cleanup = vi.fn()
      const withCleanup = vi.fn(() => cleanup)
      const view = render(<Panel target={object} />)
      const panel = screen.getByRole('region')
      expect(object.current).toBe(panel)
      view.rerender(<Panel target={withCleanup} />)
      expect(object.current).toBeNull()
      expect(withCleanup).toHaveBeenCalledExactlyOnceWith(panel)
      view.rerender(null)
      expect(cleanup).toHaveBeenCalledOnce()
      expect(withCleanup).toHaveBeenCalledOnce()
    })

    it('is left alone when only its ref is attached again', async () => {
      const first = vi.fn()
      const second = vi.fn()
      const view = render(<Panel target={first} />)
      const panel = screen.getByRole('region')
      view.rerender(<Panel target={second} />)
      await settle()
      expect(screen.getByRole('region')).toBe(panel)
      expect(panel).toHaveAttribute('data-state', 'open')
      expect(first).toHaveBeenLastCalledWith(null)
      expect(second).toHaveBeenLastCalledWith(panel)
    })
  })
})
