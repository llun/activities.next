// The kit button's classes for the error pages' actions, written out so the
// error boundaries (`app/error.tsx`, `app/global-error.tsx`), which load on
// every route, need neither `Button` (cva, Radix Slot) nor tailwind-merge: each
// boundary gets its own chunk, and the kit there cost every route ~9 KB gzip.
// `errorActionClasses.test.ts` fails when these drift from `buttonVariants`.

const BASE =
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-all cursor-pointer disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:outline-none focus-visible:border-ring dark:focus-visible:border-ring focus-visible:shadow-[0_0_0_2px_var(--background),0_0_0_4px_var(--ring)] forced-colors:focus-visible:[outline-style:solid] forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-[CanvasText] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive-text"

/** `buttonVariants({ variant: 'default' })`. */
export const ERROR_ACTION_PRIMARY_CLASS = `${BASE} bg-primary-fill text-primary-foreground border border-primary-edge shadow-[shadow:inset_0_calc(var(--edge-w,2px)*-1)_0_var(--primary-edge)] hover:bg-primary-fill-hover active:not-disabled:not-aria-disabled:translate-y-px active:not-disabled:not-aria-disabled:[--edge-w:1px] h-(--control-h) px-4 py-2 has-[>svg]:px-3`

/** `buttonVariants({ variant: 'outline' })`. */
export const ERROR_ACTION_SECONDARY_CLASS = `${BASE} bg-card border border-input shadow-[shadow:inset_0_calc(var(--edge-w,2px)*-1)_0_var(--control-edge)] hover:bg-accent hover:text-accent-foreground active:not-disabled:not-aria-disabled:translate-y-px active:not-disabled:not-aria-disabled:[--edge-w:1px] h-(--control-h) px-4 py-2 has-[>svg]:px-3`
