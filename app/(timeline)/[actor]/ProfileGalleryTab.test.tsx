/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within
} from '@testing-library/react'
import type { ReactNode } from 'react'

import {
  getAccountGalleryAlbums,
  getGalleryLifeList,
  getGalleryMap,
  getGallerySubjects
} from '@/lib/client'
import { forgetListPlaces } from '@/lib/client/listPlaceChanges'
import { SEARCH_DEBOUNCE_MS } from '@/lib/components/debounced-search-input'
import { buildAlbumCard } from '@/lib/components/gallery/__fixtures__/galleryAlbums'
import {
  buildGallerySubject,
  buildLifeListEntry
} from '@/lib/components/gallery/__fixtures__/galleryItems'
import type { GalleryMediaQuery } from '@/lib/components/gallery/galleryMediaQuery'
import type { GalleryMapResponse } from '@/lib/services/gallery/galleryEntities'
import {
  installFakeNavigation,
  uninstallFakeNavigation
} from '@/lib/testing/fakeNavigation'
import type { Attachment } from '@/lib/types/domain/attachment'

import { ProfileGalleryTab } from './ProfileGalleryTab'

const mockPush = vi.fn()
const mockReplace = vi.fn()
const mockSearchParams = { current: new URLSearchParams() }

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
  usePathname: () => '/@llun@llun.test',
  useSearchParams: () => mockSearchParams.current
}))

vi.mock('@/lib/client', () => ({
  getAccountGalleryAlbums: vi.fn(),
  getGalleryLifeList: vi.fn(),
  getGalleryMap: vi.fn(),
  getGalleryMedia: vi.fn(),
  getGallerySubjects: vi.fn()
}))

vi.mock('@/lib/components/posts/media', () => ({
  Media: ({ attachment }: { attachment?: Attachment }) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={attachment?.url} alt="" />
  )
}))

vi.mock('@/lib/components/gallery/GalleryPagedGrid', () => ({
  GalleryPagedGrid: ({
    subject,
    category,
    query,
    emptyState
  }: {
    subject?: string
    category?: string
    query?: GalleryMediaQuery
    emptyState?: ReactNode
  }) => (
    <div data-testid="paged-grid">
      subject={subject ?? ''};category={category ?? ''};q={query?.q ?? ''}
      {emptyState ? <div data-testid="grid-empty">{emptyState}</div> : null}
    </div>
  )
}))

vi.mock('@/lib/components/gallery/GalleryMap', () => ({
  GalleryMap: ({
    points,
    onSelect
  }: {
    points: { mediaId: string }[]
    onSelect?: (mediaId: string) => void
  }) => (
    <div data-testid="map">
      {points.map((point) => (
        <button key={point.mediaId} onClick={() => onSelect?.(point.mediaId)}>
          point {point.mediaId}
        </button>
      ))}
    </div>
  )
}))

const getGallerySubjectsMock = getGallerySubjects as jest.Mock
const getGalleryLifeListMock = getGalleryLifeList as jest.Mock
const getGalleryMapMock = getGalleryMap as jest.Mock
const getAlbumsMock = vi.mocked(getAccountGalleryAlbums)

const subjects = {
  groups: [
    {
      category: 'bird',
      subjects: [
        buildGallerySubject('sci:alcedo atthis', { name: 'Kingfisher' })
      ]
    }
  ],
  unidentifiedCount: 0,
  countryCount: null,
  truncated: false
}

const mapResponse: GalleryMapResponse = {
  points: [
    {
      mediaId: '11',
      statusId: 'status-11',
      latitude: 1,
      longitude: 2,
      precision: 'exact',
      subjectName: 'Kingfisher',
      placeName: 'Khao Yai',
      countryCode: null,
      thumbnailUrl: null,
      takenAt: null
    }
  ],
  countryCount: null,
  truncated: false
}

const renderTab = (
  props: Partial<React.ComponentProps<typeof ProfileGalleryTab>> = {}
) =>
  render(
    <ProfileGalleryTab
      actorId="actor-1"
      handle="@llun@llun.test"
      subviews={['subjects', 'recent', 'map', 'life-list']}
      mapProvider={{ type: 'osm' }}
      {...props}
    />
  )

const openSubview = async (name: string) => {
  const nav = screen.getByRole('navigation', { name: 'Gallery views' })
  fireEvent.keyDown(nav.querySelector('button')!, { key: 'ArrowDown' })
  fireEvent.click(await screen.findByRole('menuitem', { name }))
}

describe('ProfileGalleryTab', () => {
  beforeEach(() => {
    getGallerySubjectsMock.mockReset().mockResolvedValue(subjects)
    getGalleryLifeListMock.mockReset()
    getGalleryMapMock.mockReset()
    getAlbumsMock.mockReset()
    mockPush.mockReset()
    mockReplace.mockReset()
    mockSearchParams.current = new URLSearchParams()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('loads subjects first, with a skeleton meanwhile', async () => {
    renderTab()
    expect(screen.getByText('Loading gallery')).toBeInTheDocument()
    expect(
      await screen.findByRole('region', { name: 'Birds' })
    ).toBeInTheDocument()
    expect(getGallerySubjectsMock).toHaveBeenCalledWith('actor-1')
  })

  it('offers only the subviews it is given', async () => {
    renderTab({ subviews: ['subjects', 'recent'] })
    await screen.findByRole('region', { name: 'Birds' })

    const nav = screen.getByRole('navigation', { name: 'Gallery views' })
    fireEvent.keyDown(nav.querySelector('button')!, { key: 'ArrowDown' })
    const items = await screen.findAllByRole('menuitem')
    expect(items.map((item) => item.textContent)).toEqual([
      'Subjects',
      'Recent'
    ])
  })

  it('shows no switcher when there is a single subview', async () => {
    renderTab({ subviews: ['subjects'] })
    await screen.findByRole('region', { name: 'Birds' })
    expect(
      screen.queryByRole('navigation', { name: 'Gallery views' })
    ).not.toBeInTheDocument()
  })

  it('shows an error when subjects fail to load', async () => {
    getGallerySubjectsMock.mockRejectedValue(new Error('Nope'))
    renderTab()
    expect(await screen.findByRole('alert')).toHaveTextContent('Nope')
  })

  it('keeps a network failure out of the message and shows a server reason under it', async () => {
    getGallerySubjectsMock.mockRejectedValueOnce(
      new TypeError('Failed to fetch')
    )
    const { unmount } = renderTab()
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Failed to load subjects.')
    expect(alert).not.toHaveTextContent('Failed to fetch')
    unmount()

    getGallerySubjectsMock.mockRejectedValueOnce(new Error('Rate limited'))
    renderTab()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to load subjects.'
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Rate limited')
  })

  it('loads the panel again when Retry is pressed after a failure', async () => {
    getGallerySubjectsMock
      .mockRejectedValueOnce(new Error('Nope'))
      .mockResolvedValueOnce(subjects)
    renderTab()
    expect(await screen.findByRole('alert')).toHaveTextContent('Nope')

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    expect(
      await screen.findByRole('region', { name: 'Birds' })
    ).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(getGallerySubjectsMock).toHaveBeenCalledTimes(2)
  })

  it('filters in place to one subject, with a chip that goes back', async () => {
    renderTab()
    fireEvent.click(await screen.findByRole('button', { name: /Kingfisher/ }))

    expect(screen.getByTestId('paged-grid')).toHaveTextContent(
      'subject=sci:alcedo atthis'
    )
    expect(screen.getByText('Kingfisher')).toBeInTheDocument()

    fireEvent.click(
      screen.getByRole('button', { name: 'Back to all subjects' })
    )
    expect(
      await screen.findByRole('region', { name: 'Birds' })
    ).toBeInTheDocument()
  })

  it('See all on a category opens Recent filtered by it, and the chip clears it', async () => {
    renderTab()
    await screen.findByRole('region', { name: 'Birds' })
    fireEvent.click(screen.getByRole('button', { name: 'See all' }))

    expect(screen.getByTestId('paged-grid')).toHaveTextContent('category=bird')
    fireEvent.click(
      screen.getByRole('button', { name: 'Show all photos and videos' })
    )
    expect(screen.getByTestId('paged-grid')).toHaveTextContent(
      'subject=;category='
    )
  })

  it('links a named species to its page and filters the rest in place', async () => {
    getGalleryLifeListMock.mockResolvedValue({
      total: 2,
      byCategory: { bird: 2 },
      entries: [
        buildLifeListEntry('sci:alcedo atthis', {
          name: 'Common Kingfisher',
          scientificName: 'Alcedo atthis'
        }),
        buildLifeListEntry('name:mystery bird', {
          name: 'Mystery bird',
          scientificName: null
        }),
        // Spelled with a space where the first has a hyphen: the same slug,
        // so it keeps the in-place filter rather than opening the first's page.
        buildLifeListEntry('sci:alcedo-atthis', {
          name: 'Kingfisher spelled apart',
          scientificName: 'Alcedo-atthis'
        })
      ],
      truncated: false
    })
    renderTab()
    await screen.findByRole('region', { name: 'Birds' })
    await openSubview('Life list')

    expect(
      await screen.findByRole('link', { name: 'Common Kingfisher' })
    ).toHaveAttribute('href', '/@llun@llun.test/species/alcedo-atthis')
    fireEvent.click(
      screen.getByRole('button', { name: 'Kingfisher spelled apart' })
    )
    expect(screen.getByTestId('paged-grid')).toHaveTextContent(
      'subject=sci:alcedo-atthis'
    )
    fireEvent.click(
      screen.getByRole('button', { name: 'Back to all subjects' })
    )

    fireEvent.click(await screen.findByRole('button', { name: 'Mystery bird' }))
    expect(screen.getByTestId('paged-grid')).toHaveTextContent(
      'subject=name:mystery bird'
    )
  })

  it('says so when the life list is not public (404 -> null)', async () => {
    getGalleryLifeListMock.mockResolvedValue(null)
    renderTab()
    await screen.findByRole('region', { name: 'Birds' })
    await openSubview('Life list')
    expect(await screen.findByText('No life list to show')).toBeInTheDocument()
  })

  it("renders the map and opens the selected point's post", async () => {
    getGalleryMapMock.mockResolvedValue(mapResponse)
    renderTab()
    await screen.findByRole('region', { name: 'Birds' })
    await openSubview('Map')

    fireEvent.click(await screen.findByRole('button', { name: 'point 11' }))
    expect(mockPush).toHaveBeenCalledWith('/@llun@llun.test/status-11')
  })

  it('hands an empty point list to the map when it is not public', async () => {
    getGalleryMapMock.mockResolvedValue(null)
    renderTab()
    await screen.findByRole('region', { name: 'Birds' })
    await openSubview('Map')
    const map = await screen.findByTestId('map')
    expect(map).toBeEmptyDOMElement()
  })

  it('gives the owner a button to the full gallery', async () => {
    const { unmount } = renderTab({ isCurrentUser: true })
    await screen.findByRole('region', { name: 'Birds' })
    expect(
      screen.getByRole('link', { name: 'Manage gallery' })
    ).toHaveAttribute('href', '/gallery')
    unmount()

    renderTab({ isCurrentUser: false })
    await screen.findByRole('region', { name: 'Birds' })
    expect(screen.queryByRole('link', { name: 'Manage gallery' })).toBeNull()
  })
  describe('Albums', () => {
    const withAlbums = ['subjects', 'recent', 'albums', 'map'] as const

    it('offers the Albums chip between Recent and Map when it is given', async () => {
      renderTab({ subviews: [...withAlbums] })
      await screen.findByRole('region', { name: 'Birds' })

      const nav = screen.getByRole('navigation', { name: 'Gallery views' })
      fireEvent.keyDown(nav.querySelector('button')!, { key: 'ArrowDown' })
      const items = await screen.findAllByRole('menuitem')
      expect(items.map((item) => item.textContent)).toEqual([
        'Subjects',
        'Recent',
        'Albums',
        'Map'
      ])
    })

    it('does not offer it when the page did not, which is when the viewer has no album to open', async () => {
      renderTab({ subviews: ['subjects', 'recent', 'map'] })
      await screen.findByRole('region', { name: 'Birds' })

      const nav = screen.getByRole('navigation', { name: 'Gallery views' })
      fireEvent.keyDown(nav.querySelector('button')!, { key: 'ArrowDown' })
      expect(screen.queryByRole('menuitem', { name: 'Albums' })).toBeNull()
    })

    it('does not offer it without a handle to link an album to', async () => {
      renderTab({ subviews: [...withAlbums], handle: undefined })
      await screen.findByRole('region', { name: 'Birds' })

      const nav = screen.getByRole('navigation', { name: 'Gallery views' })
      fireEvent.keyDown(nav.querySelector('button')!, { key: 'ArrowDown' })
      expect(screen.queryByRole('menuitem', { name: 'Albums' })).toBeNull()
    })

    it('lists the account albums as links to their public pages', async () => {
      getAlbumsMock.mockResolvedValue({
        albums: [
          buildAlbumCard('a1', { title: 'Kruger' }),
          buildAlbumCard('b/2', { title: 'Lakes' })
        ],
        photoCount: 6
      })
      renderTab({ subviews: [...withAlbums] })
      await screen.findByRole('region', { name: 'Birds' })

      await openSubview('Albums')

      expect(
        await screen.findByRole('link', { name: /Kruger/ })
      ).toHaveAttribute('href', '/@llun@llun.test/albums/a1')
      expect(screen.getByRole('link', { name: /Lakes/ })).toHaveAttribute(
        'href',
        '/@llun@llun.test/albums/b%2F2'
      )
      expect(getAlbumsMock).toHaveBeenCalledWith('actor-1')
    })

    it("lists the owner's albums, private ones badged, as links to their own album page", async () => {
      getAlbumsMock.mockResolvedValue({
        albums: [
          buildAlbumCard('a1', { title: 'Kruger' }),
          buildAlbumCard('b/2', { title: 'Secret', visibility: 'private' })
        ],
        photoCount: 6
      })
      renderTab({ subviews: [...withAlbums], isCurrentUser: true })
      await screen.findByRole('region', { name: 'Birds' })

      await openSubview('Albums')

      // A private album has no public page, so neither card goes there.
      expect(
        await screen.findByRole('link', { name: /Kruger/ })
      ).toHaveAttribute('href', '/gallery/albums/a1')
      const secret = screen.getByRole('link', { name: /Secret/ })
      expect(secret).toHaveAttribute('href', '/gallery/albums/b%2F2')
      expect(
        within(secret).getByTestId('album-private-marker')
      ).toBeInTheDocument()
      expect(
        within(screen.getByRole('link', { name: /Kruger/ })).queryByTestId(
          'album-private-marker'
        )
      ).toBeNull()
    })

    it('says so when there is nothing to show', async () => {
      getAlbumsMock.mockResolvedValue({ albums: [], photoCount: 0 })
      renderTab({ subviews: [...withAlbums] })
      await screen.findByRole('region', { name: 'Birds' })

      await openSubview('Albums')

      expect(await screen.findByText('No albums to show')).toBeInTheDocument()
    })

    it('shows an error when the albums fail to load', async () => {
      getAlbumsMock.mockRejectedValue(new Error('Rate limited'))
      renderTab({ subviews: [...withAlbums] })
      await screen.findByRole('region', { name: 'Birds' })

      await openSubview('Albums')

      expect(await screen.findByRole('alert')).toHaveTextContent('Rate limited')
    })

    it('renders the AlbumsPanel directly as the active view when subviews is only albums', async () => {
      getAlbumsMock.mockResolvedValue({
        albums: [buildAlbumCard('a1', { title: 'Kruger' })],
        photoCount: 1
      })

      renderTab({ subviews: ['albums'] })

      expect(
        await screen.findByRole('link', { name: /Kruger/ })
      ).toHaveAttribute('href', '/@llun@llun.test/albums/a1')
      expect(getAlbumsMock).toHaveBeenCalledWith('actor-1')
      expect(getGallerySubjectsMock).not.toHaveBeenCalled()
      expect(
        screen.queryByRole('navigation', { name: 'Gallery views' })
      ).toBeNull()
    })
  })

  it('opens the view it had on Back from a photo’s post', async () => {
    getGalleryMapMock.mockResolvedValue(mapResponse)
    window.scrollTo = vi.fn()
    forgetListPlaces()
    const navigation = installFakeNavigation('/@llun@llun.test?tab=gallery')
    const { unmount } = renderTab()
    await openSubview('Map')
    fireEvent.click(await screen.findByRole('button', { name: 'point 11' }))
    act(() => {
      navigation.push('/@llun@llun.test/status-11')
      unmount()
    })
    act(() => navigation.go(-1))
    renderTab()
    expect(
      await screen.findByRole('button', { name: 'point 11' })
    ).toBeInTheDocument()
    uninstallFakeNavigation()
  })

  it('returns null when subviews is empty', () => {
    const { container } = renderTab({ subviews: [] })
    expect(container).toBeEmptyDOMElement()
  })

  it('returns null when subviews is only albums but handle is missing', () => {
    const { container } = renderTab({ subviews: ['albums'], handle: undefined })
    expect(container).toBeEmptyDOMElement()
  })

  describe('Photo search', () => {
    it('debounces typing, passes q to the grid, shows the empty state, and clears for visitors', async () => {
      renderTab({ isCurrentUser: false })
      await screen.findByRole('region', { name: 'Birds' })

      const input = screen.getByRole('searchbox', { name: 'Search photos' })
      expect(input).toHaveAttribute('placeholder', 'Search photos')

      vi.useFakeTimers()
      fireEvent.change(input, { target: { value: 'kingfisher' } })

      act(() => {
        vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS - 1)
      })
      expect(screen.queryByTestId('paged-grid')).not.toBeInTheDocument()

      act(() => {
        vi.advanceTimersByTime(1)
      })
      expect(screen.getByTestId('paged-grid')).toHaveTextContent(
        'subject=;category=;q=kingfisher'
      )
      // Profile tabs have no URL of their own, so the search stays out of it.
      expect(mockReplace).not.toHaveBeenCalled()
      expect(screen.getByText('No matching photos')).toBeInTheDocument()
      expect(
        screen.getByText('No photos match “kingfisher”.')
      ).toBeInTheDocument()

      // Clear via the clear button inside the input (first in the DOM; the
      // empty state's own Clear search follows it).
      fireEvent.click(
        screen.getAllByRole('button', { name: 'Clear search' })[0]
      )
      expect(screen.queryByTestId('paged-grid')).not.toBeInTheDocument()
      expect(input).toHaveValue('')
    })

    it('clears the search from the empty state Clear search button', () => {
      renderTab({ isCurrentUser: false })
      const input = screen.getByRole('searchbox', { name: 'Search photos' })
      fireEvent.change(input, { target: { value: 'heron' } })
      fireEvent.keyDown(input, { key: 'Enter' })

      expect(screen.getByTestId('paged-grid')).toHaveTextContent('q=heron')
      const clearButtons = screen.getAllByRole('button', {
        name: 'Clear search'
      })
      expect(clearButtons).toHaveLength(2)
      fireEvent.click(clearButtons[1])

      expect(screen.queryByTestId('paged-grid')).not.toBeInTheDocument()
      expect(input).toHaveValue('')
    })

    it('drops a draft still waiting out its debounce when the subview changes', async () => {
      renderTab()
      await screen.findByRole('region', { name: 'Birds' })
      const input = screen.getByRole('searchbox', { name: 'Search photos' })
      // Open the menu first so the debounce timer is the only one in play.
      const nav = screen.getByRole('navigation', { name: 'Gallery views' })
      fireEvent.keyDown(nav.querySelector('button')!, { key: 'ArrowDown' })
      const recent = await screen.findByRole('menuitem', { name: 'Recent' })

      vi.useFakeTimers()
      fireEvent.change(input, { target: { value: 'king' } })
      fireEvent.click(recent)
      act(() => {
        vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS)
      })
      expect(
        screen.getByRole('searchbox', { name: 'Search photos' })
      ).toHaveValue('')
      expect(screen.getByTestId('paged-grid')).not.toHaveTextContent('q=king')
    })

    it('hides the search on the life list and drops it when a subject opened there is closed', async () => {
      getGalleryLifeListMock.mockResolvedValue({
        total: 1,
        byCategory: { bird: 1 },
        entries: [
          buildLifeListEntry('name:mystery bird', {
            name: 'Mystery bird',
            scientificName: null
          })
        ],
        truncated: false
      })
      renderTab()
      await screen.findByRole('region', { name: 'Birds' })
      await openSubview('Life list')
      expect(
        screen.queryByRole('searchbox', { name: 'Search photos' })
      ).not.toBeInTheDocument()

      fireEvent.click(
        await screen.findByRole('button', { name: 'Mystery bird' })
      )
      const input = screen.getByRole('searchbox', { name: 'Search photos' })
      fireEvent.change(input, { target: { value: 'perch' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      expect(screen.getByTestId('paged-grid')).toHaveTextContent(
        'subject=name:mystery bird;category=;q=perch'
      )

      // Closing the subject goes back to the life list, not a search grid.
      fireEvent.click(
        screen.getByRole('button', { name: 'Back to all subjects' })
      )
      expect(screen.queryByTestId('paged-grid')).not.toBeInTheDocument()
      expect(
        screen.queryByRole('searchbox', { name: 'Search photos' })
      ).not.toBeInTheDocument()
    })
  })
})
