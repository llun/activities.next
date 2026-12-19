/**
 * @vitest-environment jsdom
 */
import { renderHook, waitFor } from '@testing-library/react'

import type { GalleryLifer } from '@/lib/services/gallery/galleryEntities'
import { GALLERY_LIFERS_MAX_MEDIA_IDS } from '@/lib/services/gallery/gallerySpecies'

import { resetGalleryLifersForTests, useGalleryLifer } from './useGalleryLifer'

const mockGetGalleryLifers = vi.fn()
vi.mock('@/lib/client', () => ({
  getGalleryLifers: (actorId: string, mediaIds: string[]) =>
    mockGetGalleryLifers(actorId, mediaIds)
}))

const AUTHOR = 'https://llun.test/users/rider'
const OTHER = 'https://llun.test/users/walker'

const lifer = (mediaId: string, number: number): GalleryLifer => ({
  mediaId,
  number,
  key: `sci:species ${number}`,
  name: `Species ${number}`,
  scientificName: `Species number${number}`,
  path: `/@rider@llun.test/species/species-number${number}`
})

describe('useGalleryLifer', () => {
  beforeEach(() => {
    resetGalleryLifersForTests()
    mockGetGalleryLifers.mockReset()
  })

  it('asks once per author for every photo on screen, and answers each', async () => {
    mockGetGalleryLifers.mockImplementation(
      async (actorId: string, mediaIds: string[]) =>
        actorId === AUTHOR && mediaIds.includes('2') ? [lifer('2', 4)] : []
    )
    const { result } = renderHook(() => [
      useGalleryLifer(AUTHOR, '1'),
      useGalleryLifer(AUTHOR, '2'),
      useGalleryLifer(OTHER, '3')
    ])

    await waitFor(() => expect(result.current[1]).toEqual(lifer('2', 4)))
    expect(result.current[0]).toBeNull()
    expect(result.current[2]).toBeNull()
    expect(mockGetGalleryLifers).toHaveBeenCalledTimes(2)
    expect(mockGetGalleryLifers).toHaveBeenCalledWith(AUTHOR, ['1', '2'])
    expect(mockGetGalleryLifers).toHaveBeenCalledWith(OTHER, ['3'])

    // An answered photo is not asked about again.
    renderHook(() => useGalleryLifer(AUTHOR, '2'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mockGetGalleryLifers).toHaveBeenCalledTimes(2)
  })

  it('asks nothing for a photo that cannot be a Lifer', async () => {
    const { result } = renderHook(() => useGalleryLifer(AUTHOR, null))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(result.current).toBeNull()
    expect(mockGetGalleryLifers).not.toHaveBeenCalled()
  })

  it('splits a long ask at the cap', async () => {
    mockGetGalleryLifers.mockResolvedValue([])
    const ids = Array.from(
      { length: GALLERY_LIFERS_MAX_MEDIA_IDS + 1 },
      (_, index) => String(index + 1)
    )
    renderHook(() => ids.map((id) => useGalleryLifer(AUTHOR, id)))

    await waitFor(() => expect(mockGetGalleryLifers).toHaveBeenCalledTimes(2))
    expect(mockGetGalleryLifers.mock.calls[0][1]).toHaveLength(
      GALLERY_LIFERS_MAX_MEDIA_IDS
    )
    expect(mockGetGalleryLifers.mock.calls[1][1]).toEqual([
      String(GALLERY_LIFERS_MAX_MEDIA_IDS + 1)
    ])
  })

  it('stops asking about an author whose life list this viewer may not see', async () => {
    mockGetGalleryLifers.mockResolvedValue(null)
    const first = renderHook(() => useGalleryLifer(AUTHOR, '1'))
    await waitFor(() => expect(mockGetGalleryLifers).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(first.result.current).toBeNull()

    const later = renderHook(() => useGalleryLifer(AUTHOR, '5'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(later.result.current).toBeNull()
    expect(mockGetGalleryLifers).toHaveBeenCalledTimes(1)
  })

  it('shows no tag when the ask fails', async () => {
    mockGetGalleryLifers.mockRejectedValue(new Error('offline'))
    const { result } = renderHook(() => useGalleryLifer(AUTHOR, '1'))
    await waitFor(() => expect(mockGetGalleryLifers).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(result.current).toBeNull()
  })
})
