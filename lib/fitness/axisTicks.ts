// Steps an axis covers its range in, at most: a 200px plot and an 80px one
// both keep their labels apart.
const MAX_STEPS = 4

/** The smallest of 1, 2, 5, 10, 20, 50, 100... that is at least `value`. */
const roundStep = (value: number): number => {
  if (value <= 1) return 1
  const power = 10 ** Math.floor(Math.log10(value))
  return (
    [1, 2, 5].map((digit) => digit * power).find((step) => step >= value) ??
    10 * power
  )
}

/**
 * The marks of a chart axis from `min` to `max`: whole multiples of a round
 * step (1, 2 or 5 times a power of ten, never below 1), the first at or below
 * `min` and the last at or above `max`. Zero is one of them when the range
 * crosses it.
 */
export const roundAxisTicks = (min: number, max: number): number[] => {
  const step = roundStep((max - min) / MAX_STEPS)
  const first = Math.floor(min / step)
  const last = Math.max(first + 1, Math.ceil(max / step))
  return Array.from(
    { length: last - first + 1 },
    (_, index) => (first + index) * step
  )
}
