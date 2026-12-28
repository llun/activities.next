'use client'

import { ComponentType, FC, useEffect, useState } from 'react'

import type { MentionSuggestionsProps } from './MentionSuggestions'

/**
 * `MentionSuggestions`, fetched the first time an `@` is typed: the home page
 * holds a composer and its first load has no room for the list. Not
 * `next/dynamic`, whose failed load (offline) would take the composer down;
 * here the next letter tries again.
 */
export const LazyMentionSuggestions: FC<MentionSuggestionsProps> = (props) => {
  const { textareaRef } = props
  const [loaded, setLoaded] = useState<{
    List: ComponentType<MentionSuggestionsProps>
  } | null>(null)

  useEffect(() => {
    const textarea = textareaRef.current
    if (!textarea || loaded) return
    const onInput = () => {
      if (!/@\S*$/.test(textarea.value.slice(0, textarea.selectionStart))) {
        return
      }
      void import('./MentionSuggestions').then(
        (module) => setLoaded({ List: module.MentionSuggestions }),
        () => undefined
      )
    }
    textarea.addEventListener('input', onInput)
    return () => textarea.removeEventListener('input', onInput)
  }, [textareaRef, loaded])

  return loaded ? <loaded.List {...props} /> : null
}
