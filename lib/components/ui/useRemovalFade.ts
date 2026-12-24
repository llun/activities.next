import { type Ref, useCallback } from 'react'

const fadeOutAfterRemoval = (node: HTMLElement) => {
  const parent = node.parentNode
  if (
    !parent ||
    // Closed through Radix's `open` prop: its closing animation has played.
    node.dataset.state !== 'open' ||
    typeof node.getAnimations !== 'function' ||
    // Animations stand still in a hidden tab, so the node would wait there.
    document.hidden ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return
  }
  // A node that leaves the page loses its scroll positions, so read them now.
  const scrolled = [node, ...node.querySelectorAll('*')]
    .filter((element) => element.scrollTop || element.scrollLeft)
    .map((element) => [element, element.scrollLeft, element.scrollTop] as const)

  // React takes the node out later in this same commit, before a paint.
  queueMicrotask(() => {
    // Still there: the ref was only attached again.
    if (node.isConnected || !parent.isConnected) return
    // A browser stops a video or sound that left the page, but only a moment
    // later, and by then it is back.
    for (const media of node.querySelectorAll<HTMLMediaElement>(
      'video, audio'
    )) {
      media.pause()
    }
    // Set while the node is out of the page, so that no transition starts.
    node.inert = true
    // Code that asks whether a dialog is open must not find this one.
    node.removeAttribute('role')
    node.dataset.state = 'closed'
    // Stay faded if the page is too busy to remove it on time.
    node.style.animationFillMode = 'forwards'
    parent.appendChild(node)
    for (const [element, left, top] of scrolled) {
      element.scrollLeft = left
      element.scrollTop = top
    }
    void Promise.allSettled(
      node.getAnimations().map((animation) => animation.finished)
    ).then(() => node.remove())
  })
}

/**
 * The closing animation of an overlay that its parent simply stops rendering.
 * React has already closed it for good (focus returned, listeners and scroll
 * lock gone); what fades is the removed node, put back as an inert picture that
 * presses, focus and screen readers pass through, until the animation its
 * `data-[state=closed]:` classes give it has ended. Reduced motion skips it.
 *
 * Pass the result as the `ref` of the element that carries `data-state`, and
 * the element's own ref as the argument.
 */
export const useRemovalFade = <T extends HTMLElement>(ref?: Ref<T>) =>
  useCallback(
    (node: T) => {
      const cleanup = typeof ref === 'function' ? ref(node) : undefined
      if (ref && typeof ref === 'object') ref.current = node
      return () => {
        fadeOutAfterRemoval(node)
        if (typeof cleanup === 'function') cleanup()
        else if (typeof ref === 'function') ref(null)
        else if (ref) ref.current = null
      }
    },
    [ref]
  )
