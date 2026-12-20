'use client'

import {
  Check,
  Code,
  Copy,
  ExternalLink,
  Image as ImageIcon,
  Link as LinkIcon,
  Loader2,
  Share2,
  X
} from 'lucide-react'
import { FC, useId, useRef, useState } from 'react'

import { FitnessRouteHeatmapData } from '@/lib/client'
import { PublicRouteHeatmapMap } from '@/lib/components/fitness/PublicRouteHeatmapMap'
import { Button } from '@/lib/components/ui/button'
import { Input } from '@/lib/components/ui/input'
import { Textarea } from '@/lib/components/ui/textarea'
import { buildHeatmapEmbedImageUrl } from '@/lib/fitness/heatmapEmbedImageUrl'
import { useAutoResizeTextarea } from '@/lib/hooks/useAutoResizeTextarea'
import { useCopyToClipboard } from '@/lib/hooks/useCopyToClipboard'
import { cn } from '@/lib/utils'
import type { PublicMapProvider } from '@/lib/utils/mapProvider'

/** Embed/image sizes offered to the owner (mirrors the design kit). */
interface EmbedSize {
  id: 'sm' | 'md' | 'lg'
  label: string
  width: number
  height: number
}

const EMBED_SIZES: readonly EmbedSize[] = [
  { id: 'sm', label: 'Small', width: 400, height: 300 },
  { id: 'md', label: 'Medium', width: 600, height: 420 },
  { id: 'lg', label: 'Large', width: 800, height: 560 }
]

type ShareTab = 'embed' | 'image' | 'link'

const TABS: readonly { id: ShareTab; label: string; icon: typeof Code }[] = [
  { id: 'embed', label: 'Embed', icon: Code },
  { id: 'image', label: 'Image', icon: ImageIcon },
  { id: 'link', label: 'Link', icon: LinkIcon }
]

/**
 * Fully escapes a label for use inside an HTML attribute in a copyable snippet
 * (& first so an already-escaped entity isn't double-encoded), so a region name
 * containing &, <, >, or " copies into a valid snippet.
 */
const escapeAttr = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

interface CopyFieldProps {
  value: string
  /** Render as a multi-line monospace snippet (code) rather than a single line. */
  mono?: boolean
  /** Accessible label for the copy button (e.g. "Copy embed code"). */
  copyLabel: string
}

/**
 * A read-only, selectable value with a copy-to-clipboard button. Used for the
 * iframe/img snippets and the public link.
 *
 * The field is the shared `Input` / `Textarea` — the design's "Copy field" is a
 * normal input (the `--input` border, the inset top shadow and the kit's
 * two-tone focus ring) with a Primary/sm button — only re-sized to the 12px /
 * 11px mono text and 10px inset the kit draws it with. The button keeps the
 * control height (`--control-h`: 36px, 40px on touch) and sits at the top of
 * the row, level with the first line of the snippet, rather than stretching to
 * a snippet that wraps to four or five lines; the single-line field is the same
 * height, so the two still line up.
 */
const CopyField: FC<CopyFieldProps> = ({ value, mono, copyLabel }) => {
  const { copied, copy } = useCopyToClipboard()
  const snippetRef = useRef<HTMLTextAreaElement>(null)
  // Grows the snippet box to show ALL of its text: `rows` cannot, because the
  // snippet's long `src` line soft-wraps, so a 3-row box scrolled the closing
  // line out of view and the number of wrapped lines depends on the box's
  // width. Browsers with `field-sizing: content` (the Textarea's default) size
  // it natively; the others get the shared hook's measured height. Each snippet
  // is at least three lines, so neither route leaves it shorter than the
  // design's three-row box, and neither caps it.
  useAutoResizeTextarea(snippetRef, value)

  return (
    <div className="flex items-start gap-2">
      {mono ? (
        <Textarea
          ref={snippetRef}
          readOnly
          rows={3}
          value={value}
          aria-label={copyLabel}
          onFocus={(event) => event.currentTarget.select()}
          className="min-h-0 min-w-0 flex-1 resize-none px-2.5 py-1.5 font-mono text-[11px] leading-relaxed md:text-[11px]"
        />
      ) : (
        <Input
          readOnly
          type="text"
          value={value}
          aria-label={copyLabel}
          onFocus={(event) => event.currentTarget.select()}
          className="flex-1 px-2.5 py-1.5 text-[12px] leading-relaxed md:text-[12px]"
        />
      )}
      <Button
        type="button"
        size="sm"
        className="h-(--control-h) shrink-0"
        onClick={() => copy(value)}
        aria-label={copyLabel}
      >
        {copied ? (
          <Check className="size-3.5" />
        ) : (
          <Copy className="size-3.5" />
        )}
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  )
}

interface ShareEnableCalloutProps {
  isSharing: boolean
  onShare: () => void
  /** Why a public link can't be made yet; disables the button when set. */
  unavailableReason?: string | null
}

/** The not-yet-shared state: an opt-in to publish a public, read-only embed. */
const ShareEnableCallout: FC<ShareEnableCalloutProps> = ({
  isSharing,
  onShare,
  unavailableReason
}) => {
  const reasonId = useId()
  return (
    <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed bg-muted/30 px-4 py-5 text-sm sm:flex-row sm:items-center sm:justify-between">
      <p className="text-muted-foreground">
        {unavailableReason ? (
          <span id={reasonId}>{unavailableReason}</span>
        ) : (
          <>
            Publish a public, read-only page and embeds of this heatmap. Anyone
            with the link can view it — you can stop sharing at any time.
          </>
        )}
      </p>
      <Button
        type="button"
        size="sm"
        className="shrink-0"
        disabled={isSharing || Boolean(unavailableReason)}
        aria-describedby={unavailableReason ? reasonId : undefined}
        onClick={onShare}
      >
        {isSharing ? (
          <Loader2 className="size-4 animate-spin" />
        ) : (
          <Share2 className="size-4" />
        )}
        Create public link
      </Button>
    </div>
  )
}

export interface HeatmapShareEmbedProps {
  shareToken: string | null | undefined
  /** Origin used to build public/embed URLs (the actor's own domain). */
  embedOrigin: string
  /** Region label for the snippet title/alt; omit for the whole-world region. */
  regionLabel?: string
  isWorld: boolean
  /** Completed heatmap data, used for the in-panel live preview. */
  heatmap: FitnessRouteHeatmapData
  /** Which map backend renders the map. */
  mapProvider: PublicMapProvider
  /** A share/unshare request is in flight for this region. */
  isSharing: boolean
  onShare: () => void
  onUnshare: () => void
  /**
   * The page shows a sport or a year, while a share always publishes the
   * region's full map: the panel says so, and leaves out the live preview,
   * which would show the filtered map rather than the one shared.
   */
  filtered?: boolean
  /** Why a public link can't be made yet, or null when it can. */
  unavailableReason?: string | null
  /** Open the panel by default (used in tests / deep links). */
  defaultOpen?: boolean
}

/**
 * Share & embed panel for a generated region heatmap. Collapsed by default to a
 * single button; opening it offers, once the heatmap is shared, three ways to
 * drop it into any other website — a live iframe embed, a static image, or a
 * link to its public page — each a copy-to-clipboard one-liner with a live
 * preview and a size selector.
 *
 * Unlike the design kit (which assumes every generated heatmap has a stable
 * public id), sharing here is an explicit, revocable opt-in: the public surface
 * is reachable only through an unguessable share token, so the panel gates the
 * tabs behind a "Create public link" action and offers "Stop sharing".
 */
export const HeatmapShareEmbed: FC<HeatmapShareEmbedProps> = ({
  shareToken,
  embedOrigin,
  regionLabel,
  isWorld,
  heatmap,
  mapProvider,
  isSharing,
  onShare,
  onUnshare,
  filtered = false,
  unavailableReason = null,
  defaultOpen = false
}) => {
  const [open, setOpen] = useState(defaultOpen)
  const [tab, setTab] = useState<ShareTab>('embed')
  const [sizeId, setSizeId] = useState<EmbedSize['id']>('md')
  const size =
    EMBED_SIZES.find((entry) => entry.id === sizeId) ?? EMBED_SIZES[1]

  const isShared = Boolean(shareToken)
  const title = isWorld ? 'Whole world' : regionLabel?.trim() || 'Map area'
  const altText = `Route heatmap — ${title}`
  const altAttr = escapeAttr(altText)

  // Normalise away any trailing slash so a base like `https://host/` can't
  // produce a double slash in the path.
  const base = embedOrigin.replace(/\/+$/, '')
  const linkUrl = shareToken ? `${base}/u/heatmaps/${shareToken}` : ''
  const embedSrc = shareToken ? `${base}/embed/heatmap/${shareToken}` : ''
  // Through the shared builder, so the route's query shape has one owner: the
  // share page's link-preview card asks the same route for the same image.
  const imageUrl = shareToken
    ? buildHeatmapEmbedImageUrl({
        origin: base,
        shareToken,
        width: size.width,
        height: size.height
      })
    : ''

  // The token (base64url) and origin (a URL.origin) can't contain attribute
  // delimiters today, but escape the URLs anyway so the copyable HTML stays
  // well-formed if either ever does — defence in depth.
  const iframeSnippet = `<iframe src="${escapeAttr(embedSrc)}" width="${size.width}" height="${size.height}"\n  loading="lazy" style="border:0;border-radius:12px"\n  title="${altAttr}"></iframe>`
  const imageSnippet = `<a href="${escapeAttr(linkUrl)}">\n  <img src="${escapeAttr(imageUrl)}" width="${size.width}" height="${size.height}" alt="${altAttr}" />\n</a>`

  if (!open) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="mt-4"
        onClick={() => setOpen(true)}
      >
        <Share2 className="size-4" />
        Share &amp; embed
      </Button>
    )
  }

  return (
    <section className="mt-4 rounded-lg border bg-background p-4">
      {/* header */}
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="flex items-start gap-2">
          <span className="mt-0.5 flex size-7 items-center justify-center rounded-md bg-primary/10 text-primary">
            <Share2 className="size-4" />
          </span>
          <div>
            <h3 className="text-sm font-semibold">Share &amp; embed</h3>
            <div className="text-[11px] text-muted-foreground">
              Drop this heatmap into any other website — live embed, image, or a
              link.
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label="Close share & embed"
          className="flex size-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="size-4" />
        </button>
      </div>

      {filtered && (
        <p className="mb-3 text-xs text-muted-foreground">
          Sharing uses All sports · All time. Filters aren&rsquo;t shared.
        </p>
      )}

      {!isShared ? (
        <ShareEnableCallout
          isSharing={isSharing}
          onShare={onShare}
          unavailableReason={unavailableReason}
        />
      ) : (
        <div className="space-y-3">
          {/* tabs */}
          <div
            role="tablist"
            aria-label="Share format"
            className="inline-flex rounded-lg border bg-muted/40 p-0.5"
          >
            {TABS.map((entry) => {
              const active = tab === entry.id
              const Icon = entry.icon
              return (
                <button
                  key={entry.id}
                  type="button"
                  role="tab"
                  id={`share-tab-${entry.id}`}
                  aria-selected={active}
                  aria-controls={`share-panel-${entry.id}`}
                  onClick={() => setTab(entry.id)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
                    active
                      ? 'bg-primary-fill text-primary-foreground shadow-[inset_0_-2px_0_var(--primary-edge)]'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  <Icon className="size-3.5" />
                  {entry.label}
                </button>
              )
            })}
          </div>

          {/* size selector — only relevant to embed/image */}
          {tab !== 'link' && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                Size
              </span>
              <div className="inline-flex items-center rounded-lg border p-0.5">
                {EMBED_SIZES.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    aria-pressed={sizeId === entry.id}
                    onClick={() => setSizeId(entry.id)}
                    className={cn(
                      'rounded-sm px-2.5 py-1 text-[11px] font-medium transition-colors',
                      sizeId === entry.id
                        ? 'bg-primary/10 text-primary-text'
                        : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    {entry.label}
                  </button>
                ))}
                <span className="self-center px-2 font-mono text-[11px] text-muted-foreground/80 tabular-nums">
                  {size.width}×{size.height}
                </span>
              </div>
            </div>
          )}

          {/* body */}
          {tab === 'embed' && (
            <div
              role="tabpanel"
              id="share-panel-embed"
              aria-labelledby="share-tab-embed"
              className="space-y-2"
            >
              <CopyField
                value={iframeSnippet}
                mono
                copyLabel="Copy embed code"
              />
              {!filtered && (
                <div
                  className="w-full overflow-hidden rounded-lg border"
                  style={{ maxWidth: size.width }}
                >
                  <PublicRouteHeatmapMap
                    heatmap={heatmap}
                    mapProvider={mapProvider}
                    token={shareToken}
                    heightClassName="h-[280px]"
                  />
                </div>
              )}
              <p className="text-[11px] text-muted-foreground">
                {filtered
                  ? 'A live, pannable map of All sports · All time — it stays in sync with the latest generated version.'
                  : 'A live, pannable map — it stays in sync with the latest generated version.'}
              </p>
            </div>
          )}

          {tab === 'image' && (
            <div
              role="tabpanel"
              id="share-panel-image"
              aria-labelledby="share-tab-image"
              className="space-y-2"
            >
              <CopyField
                value={imageSnippet}
                mono
                copyLabel="Copy image code"
              />
              <p className="text-[11px] text-muted-foreground">
                A static <code className="font-mono">.png</code> snapshot — best
                for emails, READMEs, and places that block iframes.
              </p>
            </div>
          )}

          {tab === 'link' && (
            <div
              role="tabpanel"
              id="share-panel-link"
              aria-labelledby="share-tab-link"
              className="space-y-2"
            >
              <CopyField value={linkUrl} copyLabel="Copy public link" />
              <a
                href={linkUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-primary-text hover:underline"
              >
                <ExternalLink className="size-3.5 text-primary" /> Open the
                public page
              </a>
              <p className="text-[11px] text-muted-foreground">
                Anyone with the link can view this heatmap on its own public
                page.
              </p>
            </div>
          )}

          {/* stop sharing */}
          <div className="flex items-center justify-between border-t pt-3">
            <span className="text-[11px] text-muted-foreground">
              This heatmap is public.
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-xs"
              disabled={isSharing}
              onClick={onUnshare}
            >
              {isSharing ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <X className="size-3.5" />
              )}
              Stop sharing
            </Button>
          </div>
        </div>
      )}
    </section>
  )
}
