/**
 * @vitest-environment jsdom
 */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useRouter, useSearchParams } from 'next/navigation'

import { search } from '@/lib/client'
import { forgetListPlaces } from '@/lib/client/listPlaceChanges'
import {
  type FakeNavigation,
  installFakeNavigation,
  uninstallFakeNavigation
} from '@/lib/testing/fakeNavigation'
import { createListedStatus, getRowTexts } from '@/lib/testing/statusRows'
import type { ActorProfile } from '@/lib/types/domain/actor'

import { SearchPageClient } from './SearchPageClient'

vi.mock('next/navigation', () => ({
  useRouter: vi.fn(),
  useSearchParams: vi.fn()
}))

vi.mock('@/lib/client', () => ({
  search: vi.fn(),
  getTrendingTags: vi.fn().mockResolvedValue([]),
  getRelationships: vi.fn().mockResolvedValue(new Map())
}))

vi.mock('@/lib/components/posts/posts', async () => ({
  Posts: (await import('@/lib/testing/statusRows')).StatusRows
}))

const PAGE = 20
const page = (name: string, start: number) => ({
  accounts: [],
  hashtags: [],
  statuses: Array.from({ length: PAGE }, (_, index) =>
    createListedStatus(`${name}${start + index}`)
  )
})

describe('SearchPageClient on Back', () => {
  const searchMock = vi.mocked(search)
  let navigation: FakeNavigation

  beforeEach(() => {
    forgetListPlaces()
    searchMock.mockReset()
    window.scrollTo = vi.fn()
    navigation = installFakeNavigation('/search?q=trail&type=statuses')
    vi.mocked(useSearchParams).mockImplementation(
      () =>
        new URLSearchParams(window.location.search) as unknown as ReturnType<
          typeof useSearchParams
        >
    )
    vi.mocked(useRouter).mockReturnValue({
      push: (url: string) => navigation.push(url),
      replace: vi.fn()
    } as unknown as ReturnType<typeof useRouter>)
  })

  afterEach(() => uninstallFakeNavigation())

  const element = () => (
    <SearchPageClient
      host="local.example"
      currentActor={
        { id: 'https://local.example/users/viewer' } as ActorProfile
      }
      currentTime={1_779_664_800_000}
    />
  )

  const loadTwoPages = async () => {
    searchMock
      .mockResolvedValueOnce(page('trail', 0))
      .mockResolvedValueOnce(page('trail', PAGE))
    const view = render(element())
    await screen.findByText('Delete trail0')
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await screen.findByText(`Delete trail${PAGE}`)
    return view
  }

  it('shows the results it had without searching again', async () => {
    const { unmount } = await loadTwoPages()
    fireEvent.click(screen.getByRole('button', { name: 'Delete trail3' }))
    act(() => {
      navigation.push('/post')
      unmount()
    })
    act(() => navigation.go(-1))

    render(element())
    expect(getRowTexts()).toHaveLength(2 * PAGE - 1)
    expect(getRowTexts()).not.toContain('trail3')
    expect(searchMock).toHaveBeenCalledTimes(2)

    searchMock.mockResolvedValueOnce(page('trail', 2 * PAGE))
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await screen.findByText(`Delete trail${2 * PAGE}`)
    expect(searchMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: 'trail', offset: 2 * PAGE - 1 })
    )
  })

  it('searches again after someone was hidden from the results', async () => {
    const { unmount } = await loadTwoPages()
    act(() => forgetListPlaces())
    searchMock.mockResolvedValueOnce(page('river', 0))
    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: 'river' }
    })
    fireEvent.submit(screen.getByRole('search'))
    await screen.findByText('Delete river0')

    // The next search was read since, so it is kept.
    act(() => {
      navigation.push('/post')
      unmount()
    })
    act(() => navigation.go(-1))
    const back = render(element())
    expect(getRowTexts()[0]).toBe('river0')
    expect(searchMock).toHaveBeenCalledTimes(3)

    searchMock.mockResolvedValueOnce(page('lake', 0))
    act(() => navigation.go(-1))
    back.rerender(element())
    await screen.findByText('Delete lake0')
    expect(searchMock).toHaveBeenCalledTimes(4)
  })

  it('goes back from one search to the one before it', async () => {
    const { rerender } = await loadTwoPages()
    searchMock.mockResolvedValueOnce(page('river', 0))
    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: 'river' }
    })
    fireEvent.submit(screen.getByRole('search'))
    await screen.findByText('Delete river0')

    act(() => navigation.go(-1))
    rerender(element())
    expect(getRowTexts()).toHaveLength(2 * PAGE)
    expect(getRowTexts()[0]).toBe('trail0')
    expect(searchMock).toHaveBeenCalledTimes(3)

    // Asked for again, it is a new search.
    searchMock.mockResolvedValueOnce(page('lake', 0))
    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: 'river' }
    })
    fireEvent.submit(screen.getByRole('search'))
    await screen.findByText('Delete lake0')
    expect(searchMock).toHaveBeenCalledTimes(4)
  })
})
