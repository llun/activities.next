import { Clock, Key, Lock, Search, Settings, Trash2 } from 'lucide-react'
import { FC, ReactNode } from 'react'

import {
  ErrorPageCard,
  type ErrorPageContent,
  GENERIC_ERROR_CONTENT,
  SERVER_ERROR_CONTENT
} from './error-page-card'

export type ErrorCode =
  '404' | '403' | '401' | '410' | '429' | '500' | '503' | 'generic'

// Content for every 4xx / 5xx page plus the uncategorised fallback. Only 404,
// the route-segment error boundary, and the global error boundary are wired to
// real Next.js entry points today; the rest stay here so the design is ready
// the moment those codes need a dedicated HTML page.
const ERROR_PAGES: Record<ErrorCode, ErrorPageContent> = {
  '404': {
    reason: 'Not found',
    icon: Search,
    num: '404',
    title: "We couldn't find that page",
    body: "The page you're looking for doesn't exist, or it may have moved. Check the address, or head back to your timeline.",
    meta: '404 · not found'
  },
  '403': {
    reason: 'Forbidden',
    icon: Lock,
    num: '403',
    title: "You don't have access to this",
    body: 'This post or page is restricted. You may need to follow the account, or sign in with one that has access.',
    meta: '403 · access denied'
  },
  '401': {
    reason: 'Sign-in required',
    icon: Key,
    num: '401',
    title: 'Sign in to continue',
    body: 'This page is only available to signed-in accounts. Sign in to your instance to view it.',
    meta: '401 · unauthorized'
  },
  '410': {
    reason: 'Gone',
    icon: Trash2,
    num: '410',
    title: 'This post is no longer available',
    body: 'The author deleted this post, or it was removed from the server. Nothing was kept.',
    meta: '410 · gone'
  },
  '429': {
    reason: 'Rate limited',
    icon: Clock,
    num: '429',
    title: 'Too many requests',
    body: "You've hit the rate limit for this instance. Wait a moment, then try again.",
    meta: '429 · rate limited'
  },
  '500': SERVER_ERROR_CONTENT,
  '503': {
    reason: 'Unavailable',
    icon: Settings,
    num: '503',
    title: 'Down for maintenance',
    body: "This instance is temporarily offline for maintenance. It'll be back shortly.",
    meta: '503 · scheduled maintenance'
  },
  generic: GENERIC_ERROR_CONTENT
}

interface ErrorPageProps {
  /** Which error page to render. Defaults to the 404 page. */
  code?: ErrorCode
  /** Overrides the code's technical-detail line. */
  meta?: string
  /** The ways on from the page (see `ErrorPageCard`). */
  actions?: ReactNode
  /** Fill the viewport and pad the card (the default). */
  fillViewport?: boolean
}

/** The error card for a status code (`ErrorPageCard` with that code's content). */
export const ErrorPage: FC<ErrorPageProps> = ({ code = '404', ...props }) => (
  <ErrorPageCard
    content={ERROR_PAGES[code] ?? ERROR_PAGES.generic}
    {...props}
  />
)

export {
  BackToHomeButton,
  TryAgainButton,
  errorBoundaryMeta
} from './error-page-card'

export default ErrorPage
