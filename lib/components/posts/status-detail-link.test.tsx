/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { preloadFitnessStatusDetail } from '@/app/(timeline)/[actor]/[status]/fitnessStatusDetailChunk'
import { createMockNote } from '@/lib/components/posts/__fixtures__/timeline-context'
import { getStatusDetailPathSync } from '@/lib/utils/getStatusDetailPathSync'

import { StatusDetailLink } from './status-detail-link'

vi.mock('@/app/(timeline)/[actor]/[status]/fitnessStatusDetailChunk', () => ({
  preloadFitnessStatusDetail: vi.fn()
}))

const status = createMockNote({
  id: 'https://activities.local/users/alice/statuses/1',
  text: 'Ride'
})

describe('StatusDetailLink', () => {
  it('is a real link to the post', () => {
    render(
      <StatusDetailLink status={status} onOpenStatus={vi.fn()}>
        5m
      </StatusDetailLink>
    )

    expect(screen.getByRole('link', { name: '5m' })).toHaveAttribute(
      'href',
      getStatusDetailPathSync(status)
    )
  })

  it('opens through onOpenStatus on a plain click', () => {
    const onOpenStatus = vi.fn()
    render(
      <StatusDetailLink status={status} onOpenStatus={onOpenStatus}>
        5m
      </StatusDetailLink>
    )

    const notCancelled = fireEvent.click(screen.getByRole('link'))

    expect(onOpenStatus).toHaveBeenCalledWith(status)
    expect(notCancelled).toBe(false)
  })

  it.each([
    ['a cmd-click', { metaKey: true }],
    ['a ctrl-click', { ctrlKey: true }],
    ['a shift-click', { shiftKey: true }],
    ['a middle click', { button: 1 }]
  ])('leaves %s to the browser', (_label, init) => {
    const onOpenStatus = vi.fn()
    render(
      <StatusDetailLink status={status} onOpenStatus={onOpenStatus}>
        5m
      </StatusDetailLink>
    )

    const notCancelled = fireEvent.click(screen.getByRole('link'), init)

    expect(onOpenStatus).not.toHaveBeenCalled()
    expect(notCancelled).toBe(true)
  })

  it('falls back to a button for a post with no page', () => {
    const onOpenStatus = vi.fn()
    const noActor = { ...status, actor: null }
    render(
      <StatusDetailLink status={noActor} onOpenStatus={onOpenStatus}>
        5m
      </StatusDetailLink>
    )

    fireEvent.click(screen.getByRole('button', { name: '5m' }))
    expect(onOpenStatus).toHaveBeenCalledWith(noActor)
  })

  describe('preloading a finished activity', () => {
    const withFitness = (processingStatus: 'completed' | 'processing') =>
      ({
        ...status,
        fitness: {
          id: 'fit-1',
          fileName: 'ride.fit',
          fileType: 'fit',
          processingStatus
        }
      }) as typeof status

    beforeEach(() => {
      vi.mocked(preloadFitnessStatusDetail).mockClear()
    })

    it.each([
      ['hover', (link: HTMLElement) => fireEvent.pointerEnter(link)],
      ['press', (link: HTMLElement) => fireEvent.pointerDown(link)],
      ['focus', (link: HTMLElement) => fireEvent.focus(link)],
      ['click', (link: HTMLElement) => fireEvent.click(link)]
    ])('loads its view on %s', (_name, act) => {
      render(
        <StatusDetailLink
          status={withFitness('completed')}
          onOpenStatus={vi.fn()}
        >
          5m
        </StatusDetailLink>
      )

      act(screen.getByRole('link'))

      expect(preloadFitnessStatusDetail).toHaveBeenCalled()
    })

    it('loads it for an activity still processing too, since it opens the same view', () => {
      render(
        <StatusDetailLink
          status={withFitness('processing')}
          onOpenStatus={vi.fn()}
        >
          processing
        </StatusDetailLink>
      )

      fireEvent.pointerEnter(screen.getByRole('link', { name: 'processing' }))

      expect(preloadFitnessStatusDetail).toHaveBeenCalled()
    })

    it('loads nothing for a plain post', () => {
      render(
        <StatusDetailLink status={status} onOpenStatus={vi.fn()}>
          plain
        </StatusDetailLink>
      )

      fireEvent.pointerEnter(screen.getByRole('link', { name: 'plain' }))
      fireEvent.click(screen.getByRole('link', { name: 'plain' }))

      expect(preloadFitnessStatusDetail).not.toHaveBeenCalled()
    })
  })
})
