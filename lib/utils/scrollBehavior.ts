/**
 * `smooth` for a programmatic scroll, `auto` (an instant jump) under
 * prefers-reduced-motion. Read when called, so it follows the setting live.
 */
export const scrollBehavior = (): ScrollBehavior => {
  if (typeof window === 'undefined' || !window.matchMedia) return 'smooth'
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ? 'auto'
    : 'smooth'
}
