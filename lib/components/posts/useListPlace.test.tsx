/**
 * @vitest-environment jsdom
 */
import { act, render, screen } from '@testing-library/react'
import { FC } from 'react'

import { forgetListPlaces } from '@/lib/client/listPlaceChanges'
import {
  type FakeNavigation,
  installFakeNavigation,
  uninstallFakeNavigation
} from '@/lib/testing/fakeNavigation'
import {
  StatusRows,
  createListedStatus,
  getRowTexts
} from '@/lib/testing/statusRows'
import type { Status } from '@/lib/types/domain/status'

import { useKeepListPlace, useRestoredListPlace } from './useListPlace'

const VIEWER = 'https://local.example/users/viewer'
const fresh = [createListedStatus('fresh')]
const loaded = ['a', 'b', 'c'].map((text) => createListedStatus(text))

const List: FC<{
  statuses: Status[]
  listKey?: string
  viewerId?: string | null
}> = ({ statuses, listKey = 'list', viewerId = VIEWER }) => {
  const restored = useRestoredListPlace<null>(listKey, viewerId)
  const current = restored?.feeds.main.statuses ?? statuses
  useKeepListPlace({
    listKey,
    viewerId,
    getContent: () => ({
      feeds: { main: { statuses: current, cursor: null } },
      state: null
    })
  })
  return <StatusRows statuses={current} />
}

describe('useListPlace', () => {
  let navigation: FakeNavigation
  let frames: FrameRequestCallback[]
  /** Where each row is on the page, by its text; the window is 600px high. */
  let rowTops: Record<string, number>

  beforeEach(() => {
    forgetListPlaces()
    navigation = installFakeNavigation('/list')
    frames = []
    rowTops = {}
    window.innerHeight = 600
    window.scrollY = 0
    vi.spyOn(window, 'scrollBy').mockImplementation(((options: {
      top: number
    }) => {
      window.scrollY += options.top
    }) as typeof window.scrollBy)
    vi.spyOn(window, 'scrollTo').mockImplementation(((options: {
      top: number
    }) => {
      window.scrollY = options.top
    }) as typeof window.scrollTo)
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) =>
      frames.push(callback)
    )
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {
      frames = []
    })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: Element) {
        const text = this.firstChild?.textContent?.trim() ?? ''
        const top = (rowTops[text] ?? 0) - window.scrollY
        return { top, bottom: top + 300 } as DOMRect
      }
    )
  })

  afterEach(() => {
    vi.restoreAllMocks()
    uninstallFakeNavigation()
  })

  const leaveByLink = (unmount: () => void, url = '/post') =>
    act(() => {
      navigation.push(url)
      unmount()
    })

  const goBack = (unmount: () => void = () => {}) =>
    act(() => {
      navigation.go(-1)
      unmount()
    })

  it('brings the posts back on Back, and once only', () => {
    const { unmount } = render(<List statuses={loaded} />)
    leaveByLink(unmount)
    goBack()

    const back = render(<List statuses={fresh} />)
    expect(getRowTexts()).toEqual(['a', 'b', 'c'])

    // The page put up again on the same entry is not a return.
    back.unmount()
    render(<List statuses={fresh} />)
    expect(getRowTexts()).toEqual(['fresh'])
  })

  it('brings them back on Forward too', () => {
    navigation.push('/list-again')
    const { unmount } = render(<List statuses={loaded} />)
    goBack(unmount)
    act(() => navigation.go(1))
    render(<List statuses={fresh} />)
    expect(getRowTexts()).toEqual(['a', 'b', 'c'])
  })

  it('opens afresh from a link', () => {
    const { unmount } = render(<List statuses={loaded} />)
    leaveByLink(unmount)
    // The router renders the page before the browser moves to its entry.
    render(<List statuses={fresh} />)
    act(() => navigation.push('/list'))
    expect(getRowTexts()).toEqual(['fresh'])
  })

  it('opens afresh for another list or another profile', () => {
    const { unmount } = render(<List statuses={loaded} />)
    leaveByLink(unmount)
    goBack()

    const other = render(<List statuses={fresh} listKey="other" />)
    expect(getRowTexts()).toEqual(['fresh'])
    other.unmount()
    const switched = render(
      <List
        statuses={fresh}
        viewerId="https://local.example/users/second-profile"
      />
    )
    expect(getRowTexts()).toEqual(['fresh'])
    switched.unmount()
    render(<List statuses={fresh} viewerId={null} />)
    expect(getRowTexts()).toEqual(['fresh'])
  })

  it('does not save the list under an entry that has moved on', () => {
    navigation.push('/list-again')
    const { unmount } = render(<List statuses={loaded} />)
    // Back twice before the first page is drawn: the list is still up.
    act(() => {
      navigation.go(-1)
      navigation.push('/post')
      unmount()
    })
    goBack()
    render(<List statuses={fresh} />)
    expect(getRowTexts()).toEqual(['fresh'])
  })

  it('follows a new entry for the same page', () => {
    const { unmount } = render(<List statuses={loaded} />)
    act(() => navigation.push('/list?folder=1'))
    leaveByLink(unmount)
    goBack()
    render(<List statuses={fresh} />)
    expect(getRowTexts()).toEqual(['a', 'b', 'c'])
  })

  it('puts the row that was on screen where it was, and corrects it once drawn', () => {
    rowTops = { a: 0, b: 300, c: 600 }
    const { unmount } = render(<List statuses={loaded} />)
    window.scrollY = 350
    leaveByLink(unmount)
    window.scrollY = 0
    goBack()

    rowTops = { a: 0, b: 380, c: 760 }
    render(<List statuses={fresh} />)
    // `b` was 50px above the top edge.
    expect(window.scrollY).toBe(430)

    rowTops = { a: 0, b: 400, c: 800 }
    frames.shift()?.(0)
    expect(window.scrollY).toBe(450)
  })

  it('uses the next row when the first one is gone', () => {
    rowTops = { a: 0, b: 300, c: 600 }
    const { unmount } = render(<List statuses={loaded} />)
    window.scrollY = 350
    leaveByLink(unmount)
    window.scrollY = 0
    goBack()

    const Gone: FC = () => {
      useRestoredListPlace('list', VIEWER)
      return <StatusRows statuses={[loaded[0], loaded[2]]} />
    }
    rowTops = { a: 0, c: 300 }
    render(<Gone />)
    expect(window.scrollY).toBe(50)
  })

  it('does not keep posts from before the lists were forgotten', () => {
    const { unmount, rerender } = render(<List statuses={loaded} />)
    act(() => forgetListPlaces())
    // More posts on screen do not make the first ones new.
    rerender(<List statuses={[...loaded]} />)
    leaveByLink(unmount)
    goBack()
    const back = render(<List statuses={fresh} />)
    expect(getRowTexts()).toEqual(['fresh'])

    // Read again since, the list is kept again.
    leaveByLink(back.unmount)
    goBack()
    render(<List statuses={loaded} />)
    expect(getRowTexts()).toEqual(['fresh'])
  })

  it('keeps what the list was narrowed to after they were forgotten', () => {
    const { unmount, rerender } = render(<List statuses={loaded} />)
    act(() => forgetListPlaces())
    rerender(<List statuses={loaded} listKey="other" />)
    leaveByLink(unmount)
    goBack()
    render(<List statuses={fresh} listKey="other" />)
    expect(getRowTexts()).toEqual(['a', 'b', 'c'])
  })

  it('opens afresh in a browser without the Navigation API', () => {
    uninstallFakeNavigation()
    const { unmount } = render(<List statuses={loaded} />)
    unmount()
    render(<List statuses={fresh} />)
    expect(getRowTexts()).toEqual(['fresh'])
    expect(screen.getAllByRole('list')).toHaveLength(1)
  })
})
