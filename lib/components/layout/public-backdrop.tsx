// The branded backdrop of the public pages that have no app shell (a shared
// heatmap or route): the body's dual-radial glows (app/globals.css), but at
// 10 % and 90 % of the viewport, since these pages have no sidebar to offset
// them. A fixed layer behind the content rather than `background-attachment:
// fixed`, which janks on iOS Safari. Each theme gets its own tints, the same as
// the body's, so dark mode never shows the light glows.
const LIGHT =
  'radial-gradient(1400px 800px at 10% var(--backdrop-top), hsl(24 95% 95% / 0.9), transparent 60%),' +
  'radial-gradient(1100px 800px at 90% var(--backdrop-top), hsl(200 80% 94% / 0.8), transparent 55%)'
const DARK =
  'radial-gradient(1400px 800px at 10% var(--backdrop-top), rgb(73 40 18 / 0.6), transparent 60%),' +
  'radial-gradient(1100px 800px at 90% var(--backdrop-top), rgb(25 53 67 / 0.6), transparent 55%)'

const LAYER_CLASS = 'pointer-events-none fixed inset-0 -z-10 bg-no-repeat'

export const PublicBackdrop = () => (
  <>
    <div
      aria-hidden="true"
      data-public-backdrop="light"
      className={`${LAYER_CLASS} dark:hidden`}
      style={{ backgroundImage: LIGHT }}
    />
    <div
      aria-hidden="true"
      data-public-backdrop="dark"
      className={`${LAYER_CLASS} hidden dark:block`}
      style={{ backgroundImage: DARK }}
    />
  </>
)
