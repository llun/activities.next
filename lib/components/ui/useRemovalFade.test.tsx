/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, render, screen } from '@testing-library/react'
import { ReactNode, StrictMode } from 'react'

import { DayDetailsSheet } from '@/lib/components/fitness/calendar/DayDetailsSheet'
import { MediasModal } from '@/lib/components/medias-modal/medias-modal'
import { Dialog, DialogContent, DialogTitle } from '@/lib/components/ui/dialog'
import { DateKey, parseDateKey } from '@/lib/fitness/calendar/localDay'

import { useRemovalFade } from './useRemovalFade'

// jsdom runs no animations: every element has one that ends when told to.
let endAnimations: () => void
let reducedMotion = false

beforeEach(() => {
  reducedMotion = false
  const finished = new Promise<void>((resolve) => {
    endAnimations = resolve
  })
  Element.prototype.getAnimations = () => [{ finished } as unknown as Animation]
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: reducedMotion && query.includes('prefers-reduced-motion'),
    addEventListener: () => {},
    removeEventListener: () => {}
  }))
})

afterEach(() => {
  Reflect.deleteProperty(Element.prototype, 'getAnimations')
  vi.unstubAllGlobals()
})

const settle = () => act(async () => {})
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

  it('leaves the element alone when only its ref is attached again', async () => {
    const Panel = ({
      target
    }: {
      target: (node: HTMLElement | null) => void
    }) => (
      <div
        ref={useRemovalFade<HTMLDivElement>(target)}
        data-state="open"
        role="region"
      />
    )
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
