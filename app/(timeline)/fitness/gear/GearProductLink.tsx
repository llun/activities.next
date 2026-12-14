'use client'

import { ExternalLink } from 'lucide-react'
import { FC, MouseEventHandler } from 'react'

import { getProductUrlHostname } from '@/app/(timeline)/fitness/gear/gearUi'

interface Props {
  /** The stored value, which may be anything a pre-validation row carried. */
  productUrl: string | null
  /**
   * Needed inside a row that navigates on click: without stopping the event
   * the anchor opens the vendor's page AND the row pushes the gear's route
   * behind it.
   */
  onClick?: MouseEventHandler<HTMLAnchorElement>
}

/** Whether a stored product URL is one `GearProductLink` turns into a link. */
export const hasGearProductPage = (productUrl: string | null): boolean =>
  Boolean(productUrl && getProductUrlHostname(productUrl))

/**
 * The manufacturer's page a gear links out to. Shared by every surface that
 * shows one — a bike's page, a pair of shoes', a device's, and the gear list
 * tables — because a reader who learns what the link looks like on one should
 * not have to learn it again on another.
 *
 * The anchor is gated on `getProductUrlHostname`, not on the string being
 * non-empty: it returns null for anything that is not an http(s) URL, so a row
 * predating the API's validation cannot turn into a `javascript:` href here.
 * With no page it is an em dash (a table cell keeps its place); a page header
 * leaves it out altogether (`hasGearProductPage`). Adding one is a field of
 * the gear's Edit form, not a prompt repeated on every row.
 *
 * The hostname is what is shown ("moots.com", not the full URL), which leaves
 * the link with no accessible name beyond a domain — hence the `aria-label`,
 * which keeps the visible text inside it. The orange is `text-primary-text`,
 * the accessible foreground twin of `--primary`: `text-primary` itself is
 * 3.37:1 on the card and fails AA for text.
 */
export const GearProductLink: FC<Props> = ({ productUrl, onClick }) => {
  const hostname = getProductUrlHostname(productUrl)

  if (!productUrl || !hostname) {
    return (
      <>
        <span aria-hidden="true">—</span>
        <span className="sr-only">No product page</span>
      </>
    )
  }

  return (
    <a
      href={productUrl}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Product page: ${hostname}`}
      className="inline-flex items-center gap-1 font-medium text-primary-text hover:underline"
      onClick={onClick}
    >
      <ExternalLink className="size-3 shrink-0" aria-hidden="true" />
      {hostname}
    </a>
  )
}
