import { useRef, useState } from 'react'

/** What every send button reads while files are being added. */
export const ADDING_LABEL = 'Adding…'

/**
 * Counts the picked, pasted, dropped and shared files still being prepared
 * (resized, a video's poster taken). They are not in the composer yet, so
 * nothing can be sent until they are: every send path asks `isPreparingNow`.
 */
export const usePreparingFiles = () => {
  const countRef = useRef(0)
  const [count, setCount] = useState(0)
  const isPreparing = count > 0

  const trackPreparing = (work: Promise<unknown>) => {
    const add = (by: number) => {
      countRef.current += by
      setCount(countRef.current)
    }
    add(1)
    const done = () => add(-1)
    work.then(done, done)
  }

  return {
    trackPreparing,
    isPreparing,
    // The ref: a send right after a drop comes before the render. The state: a
    // handler of the render before the files landed would send without them.
    isPreparingNow: () => isPreparing || countRef.current > 0
  }
}

/** Not `disabled` while adding: that would take the keyboard focus away. */
export const getSendButtonProps = (isAdding: boolean, disabled: boolean) => ({
  disabled: disabled && !isAdding,
  'aria-disabled': isAdding || undefined,
  className: isAdding ? 'opacity-50' : undefined
})
