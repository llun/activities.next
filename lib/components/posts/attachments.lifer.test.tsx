/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { resetGalleryLifersForTests } from '@/lib/components/gallery/useGalleryLifer'
import type { GalleryLifer } from '@/lib/services/gallery/galleryEntities'

import { Attachments } from './attachments'
import {
  buildAttachment,
  buildNoteStatus,
  resetAttachmentTestState
} from './attachments.testUtils'

const mockGetGalleryLifers = vi.fn()
vi.mock('@/lib/client', () => ({
  getGalleryLifers: (actorId: string, mediaIds: string[]) =>
    mockGetGalleryLifers(actorId, mediaIds)
}))

const puffin: GalleryLifer = {
  mediaId: '12',
  number: 1,
  key: 'sci:fratercula arctica',
  name: 'Atlantic puffin',
  scientificName: 'Fratercula arctica',
  path: '/@llun@activities.local/species/fratercula-arctica'
}

beforeEach(() => {
  resetAttachmentTestState()
  resetGalleryLifersForTests()
  mockGetGalleryLifers.mockReset()
  mockGetGalleryLifers.mockImplementation(
    async (_: string, mediaIds: string[]) =>
      mediaIds.includes('12') ? [puffin] : []
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Attachments Lifer line', () => {
  it('names the species under its first-sighting photo, linked to its page, with its number', async () => {
    render(
      <Attachments
        status={buildNoteStatus([
          buildAttachment({ mediaId: '12', name: 'On the cliff at dawn' })
        ])}
        onMediaSelected={vi.fn()}
      />
    )

    expect(
      await screen.findByRole('link', { name: 'Atlantic puffin' })
    ).toHaveAttribute('href', puffin.path)
    expect(screen.getByText('Fratercula arctica').tagName).toBe('I')
    expect(screen.getByText('Lifer #1')).toBeInTheDocument()
    // The photo's own caption says something else, so it stays.
    expect(screen.getByText('On the cliff at dawn')).toBeInTheDocument()
    expect(mockGetGalleryLifers).toHaveBeenCalledWith(
      'https://activities.local/users/llun',
      ['12']
    )
  })

  it.each([
    'Atlantic puffin (Fratercula arctica)',
    'atlantic puffin.',
    'Fratercula  arctica'
  ])(
    'lets the line stand in for a caption that only names the species (%s)',
    async (name) => {
      const { container } = render(
        <Attachments
          status={buildNoteStatus([buildAttachment({ mediaId: '12', name })])}
          onMediaSelected={vi.fn()}
        />
      )

      await screen.findByText('Lifer #1')
      // No caption paragraph: the line is the only text under the photo.
      expect(container.querySelector('p.line-clamp-3')).toBeNull()
      // The photo's label still carries its alt text.
      expect(
        screen.getByRole('button', {
          name: `Open media: ${name.replace(/\s+/g, ' ')}`
        })
      ).toBeInTheDocument()
    }
  )

  it('tags only the Lifer photo in a strip, asking once for the post', async () => {
    render(
      <Attachments
        status={buildNoteStatus([
          buildAttachment({ mediaId: '11', width: 400, height: 300 }),
          buildAttachment({ mediaId: '12', width: 400, height: 300 })
        ])}
        onMediaSelected={vi.fn()}
      />
    )

    expect(await screen.findAllByText('Lifer #1')).toHaveLength(1)
    expect(mockGetGalleryLifers).toHaveBeenCalledTimes(1)
    expect(mockGetGalleryLifers).toHaveBeenCalledWith(
      'https://activities.local/users/llun',
      ['11', '12']
    )
  })

  it('never asks about a post from another server', async () => {
    render(
      <Attachments
        status={{
          ...buildNoteStatus([buildAttachment({ mediaId: '12', name: 'A' })]),
          isLocalActor: false
        }}
        onMediaSelected={vi.fn()}
      />
    )

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mockGetGalleryLifers).not.toHaveBeenCalled()
    expect(screen.queryByText('Lifer #1')).not.toBeInTheDocument()
  })
})
