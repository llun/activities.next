'use client'

import {
  FC,
  ReactNode,
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState
} from 'react'

interface UnreadMarksValue {
  /** Whether a row holding these notification ids is still marked unread. */
  isMarked: (ids: string[]) => boolean
  /** Takes the marks off these ids, or with `true` puts them back. */
  setMarked: (ids: string[], marked: boolean) => void
}

const UnreadMarksContext = createContext<UnreadMarksValue | null>(null)

interface Props {
  // The unread ids in this server render of the page (expanded to grouped ids).
  unreadIds: string[]
  children: ReactNode
}

/**
 * Which rows look unread. Rows are marked read on the server as they scroll
 * into view, but one that was unread when it arrived keeps its mark for the
 * rest of the visit, so the reader can still see what is new.
 *
 * A mark is an id, not a row: a new like can regroup a row under another id. A
 * later server render (the refresh after rows are marked read, the Refresh
 * button, a filter tab, another page) only adds marks for ids it brings unread
 * for the first time. Next.js keeps this state while only the search params
 * change, and drops it when the reader leaves the page or reloads it.
 */
export const UnreadMarksProvider: FC<Props> = ({ unreadIds, children }) => {
  // An id stays in the map once its mark is taken off, so a render that still
  // calls it unread (one that raced Mark all read) does not mark it again.
  const [marks, setMarks] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(unreadIds.map((id) => [id, true]))
  )
  const arrived = unreadIds.filter((id) => !marks.has(id))
  if (arrived.length > 0) {
    setMarks(new Map([...marks, ...arrived.map((id) => [id, true] as const)]))
  }

  const isMarked = useCallback(
    (ids: string[]) => ids.some((id) => marks.get(id)),
    [marks]
  )
  const setMarked = useCallback(
    (ids: string[], marked: boolean) =>
      setMarks(
        (current) =>
          new Map([...current, ...ids.map((id) => [id, marked] as const)])
      ),
    []
  )
  const value = useMemo(() => ({ isMarked, setMarked }), [isMarked, setMarked])
  return (
    <UnreadMarksContext.Provider value={value}>
      {children}
    </UnreadMarksContext.Provider>
  )
}

export const useUnreadMarks = (): UnreadMarksValue => {
  const value = useContext(UnreadMarksContext)
  if (!value) {
    throw new Error('useUnreadMarks needs an UnreadMarksProvider')
  }
  return value
}
