'use client'

import { createContext, useContext, useEffect } from 'react'

export interface NewPostContextValue {
  /**
   * Opens New post: on Timeline it scrolls to the top composer and focuses
   * it; anywhere else it opens the composer dialog.
   */
  openNewPost: () => void
  /**
   * Timeline's top composer registers its wrapper here, so New post focuses
   * it instead of opening a second composer, and the phone's floating button
   * hides while it is on screen. Returns the unregister function.
   */
  registerInlineComposer: (element: HTMLElement) => () => void
  /**
   * A page with its own bottom bar (the gallery selection bar) hides the
   * phone's floating button while it shows. Returns the release function.
   */
  suppressFloatingButton: () => () => void
}

export const NewPostContext = createContext<NewPostContextValue | null>(null)

/** The New post controls, or null outside a signed-in `(timeline)` page. */
export const useNewPost = (): NewPostContextValue | null =>
  useContext(NewPostContext)

/** Hides the phone's floating New post button while `active` is true. */
export const useSuppressFloatingNewPostButton = (active: boolean) => {
  const context = useNewPost()
  const suppress = context?.suppressFloatingButton
  useEffect(() => {
    if (!active || !suppress) return
    return suppress()
  }, [active, suppress])
}
