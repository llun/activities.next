'use client'

import {
  FC,
  ReactNode,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState
} from 'react'

export interface PlaybackPreferencesContextValue {
  autoplayGifs: boolean
  setAutoplayGifs: (enabled: boolean) => void
  // Reply, boost and like counts under posts (Settings > Posting & reading >
  // Show interaction counts in feeds). A post's own page always shows them.
  showCounts: boolean
  setShowCounts: (enabled: boolean) => void
}

const DEFAULT_PREFERENCES: PlaybackPreferencesContextValue = {
  autoplayGifs: false,
  setAutoplayGifs: () => {},
  showCounts: true,
  setShowCounts: () => {}
}

export const PlaybackPreferencesContext =
  createContext<PlaybackPreferencesContextValue>(DEFAULT_PREFERENCES)

export interface PlaybackPreferencesProviderProps {
  actorId?: string | null
  initialAutoplayGifs?: boolean
  initialShowCounts?: boolean
  children: ReactNode
}

export const PlaybackPreferencesProvider: FC<
  PlaybackPreferencesProviderProps
> = ({
  actorId,
  initialAutoplayGifs = false,
  initialShowCounts = true,
  children
}) => {
  const [autoplayGifs, setAutoplayGifs] = useState(initialAutoplayGifs)
  const [showCounts, setShowCounts] = useState(initialShowCounts)

  useEffect(() => {
    setAutoplayGifs(initialAutoplayGifs)
  }, [actorId, initialAutoplayGifs])

  useEffect(() => {
    setShowCounts(initialShowCounts)
  }, [actorId, initialShowCounts])

  const value = useMemo(
    () => ({
      autoplayGifs,
      setAutoplayGifs,
      showCounts,
      setShowCounts
    }),
    [autoplayGifs, showCounts]
  )

  return (
    <PlaybackPreferencesContext.Provider value={value}>
      {children}
    </PlaybackPreferencesContext.Provider>
  )
}

export const usePlaybackPreferences = () =>
  useContext(PlaybackPreferencesContext)

/**
 * Shows the counts whatever the viewer chose, for a post's own page: the
 * Reading switch hides them in feeds only.
 */
export const AlwaysShowCounts: FC<{ children: ReactNode }> = ({ children }) => {
  const parent = useContext(PlaybackPreferencesContext)
  const value = useMemo(() => ({ ...parent, showCounts: true }), [parent])
  return (
    <PlaybackPreferencesContext.Provider value={value}>
      {children}
    </PlaybackPreferencesContext.Provider>
  )
}
