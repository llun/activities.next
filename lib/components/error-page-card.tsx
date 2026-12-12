import { AlertTriangle, type LucideIcon } from 'lucide-react'
import { FC, ReactNode } from 'react'

import { cn } from '@/lib/utils'

import {
  ERROR_ACTION_PRIMARY_CLASS,
  ERROR_ACTION_SECONDARY_CLASS
} from './errorActionClasses'

// The error card and its actions, apart from the content of every code
// (`error-page.tsx`): the error boundaries (`app/error.tsx`,
// `app/global-error.tsx`) load on every route, each in a chunk of its own, so
// they take only this module and the two contents they show.

export interface ErrorPageContent {
  /** Short label shown in the eyebrow pill above the hero. */
  reason: string
  /** Lucide icon paired with the reason in the eyebrow pill. */
  icon: LucideIcon
  /** Giant status code rendered as the hero. `null` falls back to a glyph. */
  num: string | null
  /** Heading shown below the hero. */
  title: string
  /** Supporting copy under the heading. */
  body: string
  /** Default monospace technical-detail line. Overridable per render. */
  meta: string
}

/** The route-segment error boundary's page. */
export const SERVER_ERROR_CONTENT: ErrorPageContent = {
  reason: 'Server error',
  icon: AlertTriangle,
  num: '500',
  title: 'Something went wrong on our end',
  body: "The server ran into an unexpected error. It's not you — try again in a moment.",
  meta: '500 · server error'
}

/** The uncategorised fallback, and the global error boundary's page. */
export const GENERIC_ERROR_CONTENT: ErrorPageContent = {
  reason: 'Error',
  icon: AlertTriangle,
  num: null,
  title: "Something isn't working",
  body: 'An unexpected error occurred. Try again, or head back to your timeline.',
  meta: 'unexpected error'
}

interface ErrorPageCardProps {
  /** What the card says. */
  content: ErrorPageContent
  /**
   * Overrides the default monospace technical-detail line (e.g. to surface a
   * request digest from an error boundary). Falls back to the per-code default.
   */
  meta?: string
  /**
   * The ways on from the page (Try again, Back to home), shown under the body.
   * Every error page offers at least one, so nobody is left at a dead end.
   */
  actions?: ReactNode
  /**
   * Fill the viewport and pad the card (the default). Off inside a layout that
   * already centres and pads its column, such as the auth pages, so the card
   * takes that column's width instead of a second full-height box.
   */
  fillViewport?: boolean
}

/**
 * Builds the monospace technical-detail line for a Next.js error boundary.
 * Prefers the production-safe `digest` (a hash that maps to a server log entry);
 * when there is no digest, surfaces the raw `error.message` only in development
 * so it never leaks internal details — or clutters the polished card — in
 * production. Returns `undefined` to fall back to the content's default meta.
 */
export function errorBoundaryMeta(
  prefix: string,
  error?: (Error & { digest?: string }) | null
): string | undefined {
  // Defensive: a thrown non-Error value (or a missing one) must not crash the
  // boundary itself, so guard every property access and fall back to the
  // per-code default meta.
  if (error?.digest) return `${prefix} · ${error.digest}`
  if (process.env.NODE_ENV === 'development' && error?.message) {
    return `${prefix} · ${error.message}`
  }
  return undefined
}

/**
 * Centered hero error card from the design system's `web-errors` UI kit. The
 * hero is the giant status code in Activity orange (or an alert glyph for the
 * uncategorised fallback), wrapped in a reason pill → title → body → mono
 * technical line. The dual-tint backdrop comes from `body` in `globals.css`, so
 * this component intentionally stays backdrop-free and works in both the server
 * tree (`not-found`) and the client error boundaries (`error`/`global-error`).
 */
export const ErrorPageCard: FC<ErrorPageCardProps> = ({
  content,
  meta,
  actions,
  fillViewport = true
}) => {
  const ReasonIcon = content.icon
  const technicalDetail = meta ?? content.meta

  return (
    // min-h-dvh (dynamic viewport height) rather than min-h-screen/100vh so the
    // card stays centered without the mobile address-bar gap.
    <div className={cn('flex flex-col', fillViewport && 'min-h-dvh')}>
      {/* Neutral wrapper (not <main>): this component renders inside the server
          tree (not-found) and the client error boundaries. Each entry point,
          or the layout around it, provides the <main> landmark, so the
          component must not add a second one. */}
      <div
        className={cn(
          'flex flex-1 items-center justify-center',
          fillViewport && 'p-4 sm:p-6'
        )}
      >
        <div
          className={cn(
            'bg-card flex w-full flex-col items-center rounded-xl border px-[22px] py-7 text-center',
            'sm:max-w-[480px] sm:px-10 sm:py-11'
          )}
        >
          {/* Reason eyebrow pill */}
          <div className="bg-background text-muted-foreground inline-flex items-center gap-1.5 rounded-sm border px-2.5 py-1 font-mono text-xs tabular-nums">
            <ReasonIcon className="size-[13px]" aria-hidden="true" />
            <span>{content.reason}</span>
          </div>

          {/* Hero: giant code, or a glyph for the uncategorised fallback */}
          {content.num ? (
            <div className="text-primary mt-3.5 text-[76px] font-semibold leading-none tracking-[-0.03em] sm:mt-[18px] sm:text-[112px]">
              {content.num}
            </div>
          ) : (
            <div className="text-primary mb-1 mt-4 sm:mt-[22px]">
              <AlertTriangle
                className="size-16 sm:size-[88px]"
                aria-hidden="true"
              />
            </div>
          )}

          {/* Title */}
          <h1 className="mt-3 text-xl font-semibold leading-[1.25] tracking-[-0.01em] text-pretty sm:mt-4 sm:text-2xl">
            {content.title}
          </h1>

          {/* Body */}
          <p className="text-muted-foreground mt-2.5 max-w-[380px] text-sm leading-[1.6] text-pretty sm:text-[15px]">
            {content.body}
          </p>

          {actions ? (
            <div
              data-error-actions=""
              className="mt-6 flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:justify-center"
            >
              {actions}
            </div>
          ) : null}

          {/* Technical detail */}
          <div className="mt-[22px] w-full border-t pt-4 sm:mt-7">
            <code className="text-muted-foreground block font-mono text-xs leading-4">
              {technicalDetail}
            </code>
          </div>
        </div>
      </div>
    </div>
  )
}

/** Retries the failed segment: the error boundaries' first action. */
export const TryAgainButton: FC<{ onRetry: () => void }> = ({ onRetry }) => (
  <button
    type="button"
    data-slot="button"
    className={ERROR_ACTION_PRIMARY_CLASS}
    onClick={() => onRetry()}
  >
    Try again
  </button>
)

/** The way out of an error page: the home page, Timeline when signed in. */
export const BackToHomeButton: FC<{ variant?: 'default' | 'outline' }> = ({
  variant = 'default'
}) => (
  // A plain link, not next/link: a full load is the surest way out of a
  // broken page, and next/link would be bundled again into each error
  // boundary's chunk, which every route loads.
  // eslint-disable-next-line @next/next/no-html-link-for-pages
  <a
    href="/"
    data-slot="button"
    className={
      variant === 'outline'
        ? ERROR_ACTION_SECONDARY_CLASS
        : ERROR_ACTION_PRIMARY_CLASS
    }
  >
    Back to home
  </a>
)
