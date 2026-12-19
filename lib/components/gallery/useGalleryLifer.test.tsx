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

  it('shows no tag when the ask fails, and asks again when the photo is shown again', async () => {
    mockGetGalleryLifers.mockRejectedValueOnce(new Error('offline'))
    const first = renderHook(() => useGalleryLifer(AUTHOR, '1'))
    await waitFor(() => expect(mockGetGalleryLifers).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(first.result.current).toBeNull()

    mockGetGalleryLifers.mockResolvedValueOnce([lifer('1', 2)])
    const again = renderHook(() => useGalleryLifer(AUTHOR, '1'))
    await waitFor(() => expect(again.result.current).toEqual(lifer('1', 2)))
    expect(mockGetGalleryLifers).toHaveBeenCalledTimes(2)
  })

  it('shows one author’s tags while another author’s ask is still out', async () => {
    mockGetGalleryLifers.mockImplementation(
      (actorId: string): Promise<GalleryLifer[]> =>
        actorId === AUTHOR
          ? Promise.resolve([lifer('1', 1)])
          : new Promise(() => {})
    )
    const { result } = renderHook(() => [
      useGalleryLifer(AUTHOR, '1'),
      useGalleryLifer(OTHER, '2')
    ])
    await waitFor(() => expect(result.current[0]).toEqual(lifer('1', 1)))
    expect(result.current[1]).toBeNull()
  })

  it('asks once about a photo shown again while its ask is out', async () => {
    let answer: (lifers: GalleryLifer[]) => void = () => {}
    mockGetGalleryLifers.mockImplementation(
      () =>
        new Promise<GalleryLifer[]>((resolve) => {
          answer = resolve
        })
    )
    const first = renderHook(() => useGalleryLifer(AUTHOR, '1'))
    await waitFor(() => expect(mockGetGalleryLifers).toHaveBeenCalledTimes(1))

    const second = renderHook(() => useGalleryLifer(AUTHOR, '1'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mockGetGalleryLifers).toHaveBeenCalledTimes(1)

    answer([lifer('1', 3)])
    await waitFor(() => expect(second.result.current).toEqual(lifer('1', 3)))
    expect(first.result.current).toEqual(lifer('1', 3))
  })

  it('stops asking about an author found hidden on a later part, keeping the first part’s tags', async () => {
    mockGetGalleryLifers
      .mockResolvedValueOnce([lifer('1', 1)])
      .mockResolvedValueOnce(null)
    const ids = Array.from(
      { length: GALLERY_LIFERS_MAX_MEDIA_IDS + 1 },
      (_, index) => String(index + 1)
    )
    const { result } = renderHook(() =>
      ids.map((id) => useGalleryLifer(AUTHOR, id))
    )
    await waitFor(() => expect(mockGetGalleryLifers).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(result.current[0]).toEqual(lifer('1', 1)))

    // Neither the hidden part's photo shown again nor a new photo is asked.
    mockGetGalleryLifers.mockResolvedValue([lifer('999', 9)])
    renderHook(() => [
      useGalleryLifer(AUTHOR, ids.at(-1)),
      useGalleryLifer(AUTHOR, '999')
    ])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mockGetGalleryLifers).toHaveBeenCalledTimes(2)
  })

  it('shows no tag for an answer of the wrong shape, and asks again later', async () => {
    mockGetGalleryLifers.mockResolvedValueOnce({ lifers: 'nope' })
    const first = renderHook(() => useGalleryLifer(AUTHOR, '1'))
    await waitFor(() => expect(mockGetGalleryLifers).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(first.result.current).toBeNull()

    mockGetGalleryLifers.mockResolvedValueOnce([lifer('1', 5)])
    const again = renderHook(() => useGalleryLifer(AUTHOR, '1'))
    await waitFor(() => expect(again.result.current).toEqual(lifer('1', 5)))
  })

  it('drops an answer that arrives after a reset', async () => {
    let answer: (lifers: GalleryLifer[]) => void = () => {}
    mockGetGalleryLifers.mockImplementationOnce(
      () =>
        new Promise<GalleryLifer[]>((resolve) => {
          answer = resolve
        })
    )
    renderHook(() => useGalleryLifer(AUTHOR, '1'))
    await waitFor(() => expect(mockGetGalleryLifers).toHaveBeenCalledTimes(1))
    resetGalleryLifersForTests()
    answer([lifer('1', 1)])
    await new Promise((resolve) => setTimeout(resolve, 0))

    mockGetGalleryLifers.mockResolvedValueOnce([])
    const later = renderHook(() => useGalleryLifer(AUTHOR, '1'))
    await waitFor(() => expect(mockGetGalleryLifers).toHaveBeenCalledTimes(2))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(later.result.current).toBeNull()
  })
})
