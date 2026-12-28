import { useEffect, useRef, useState } from 'react'

/** Post, or offline: queue it, or save it as a draft. */
export type ComposerSend = 'post' | 'queue' | 'save'

interface Waiting {
  send: ComposerSend
  target: string
}

/**
 * Holds a send back while picked, pasted or dropped files are still being
 * prepared (resized, a video's poster taken): they are not in the composer yet,
 * and the post would go out without them. `run` is called by a later render,
 * so it reads the composer with those files in it and checks it again.
 */
export const useSendAfterMedia = ({
  target,
  isHeld = false,
  run
}: {
  /** What the content is written for: a held send never goes to another. */
  target: string
  /** Something else the new files need is still being read. */
  isHeld?: boolean
  run: (send: ComposerSend) => void
}) => {
  // The ref too: a send right after a drop comes before the render.
  const preparingRef = useRef(0)
  const [preparing, setPreparing] = useState(0)
  const [waiting, setWaiting] = useState<Waiting | null>(null)

  const trackPreparing = (work: Promise<unknown>) => {
    const count = (by: number) => {
      preparingRef.current += by
      setPreparing(preparingRef.current)
    }
    count(1)
    const done = () => count(-1)
    work.then(done, done)
  }

  /** True when the send has to wait; it then goes out by itself. */
  const holdSend = (send: ComposerSend) => {
    if (preparingRef.current === 0) return false
    setWaiting({ send, target })
    return true
  }

  useEffect(() => {
    if (!waiting) return
    if (waiting.target !== target) {
      setWaiting(null)
      return
    }
    if (preparing > 0 || isHeld) return
    setWaiting(null)
    run(waiting.send)
    // `run` is the one of the render that ended the wait.
  }, [waiting, target, preparing, isHeld])

  return {
    trackPreparing,
    holdSend,
    isHoldingSend: waiting !== null,
    /** For a file that was refused: its author has to see that first. */
    cancelHeldSend: () => setWaiting(null)
  }
}
