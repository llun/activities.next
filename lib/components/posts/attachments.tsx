'use client'

import { EyeOff, Pause, Play } from 'lucide-react'
import {
  CSSProperties,
  FC,
  MouseEvent,
  UIEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'

import { CustomEmojiText } from '@/lib/components/actors/ActorDisplayName'
import { useGalleryLifer } from '@/lib/components/gallery/useGalleryLifer'
import { Button } from '@/lib/components/ui/button'
import type { Attachment } from '@/lib/types/domain/attachment'
import {
  BLUESKY_VIDEO_MEDIA_TYPE,
  isAudibleAttachment,
  isBlueskyVideoPlaylistUrl,
  isVisualAttachment
} from '@/lib/types/domain/attachmentHelpers'
import type { Status, StatusNote } from '@/lib/types/domain/status'
import { StatusType } from '@/lib/types/domain/statusHelpers'
import { cn } from '@/lib/utils'
import { isGeneratedRouteMapName } from '@/lib/utils/routeMapAttachmentName'

import { BlurhashCanvas } from './BlurhashCanvas'
import { LiferCaption, isCaptionOfLifer } from './LiferCaption'
import { MediaStripEdges } from './MediaStripEdges'
import { Media } from './media'
import { useBlueskyVideoPlayback } from './useBlueskyVideoPlayback'
import {
  SCROLL_EDGE_TOLERANCE,
  useMediaStripScroll
} from './useMediaStripScroll'

export type OnMediaSelectedHandle = (
  allMedias: Attachment[],
  selectedMediaIndex: number
) => void

const STRIP_ROW_HEIGHT = 240
const SINGLE_MAX_HEIGHT = 420
const STRIP_ITEM_MAX_WIDTH = '78%'
const STRIP_SNAP_TYPE = 'x proximity'
const FALLBACK_ASPECT_RATIO = 4 / 3
const FALLBACK_ASPECT_RATIO_CSS = '4 / 3'
const MIN_ASPECT_RATIO = 1 / 3
const MAX_ASPECT_RATIO = 3
const MIN_MEDIA_WIDTH = 44

const getMediaGeometry = ({ width, height }: Attachment) => {
  if (!width || !height || width <= 0 || height <= 0) {
    return {
      ratio: FALLBACK_ASPECT_RATIO,
      aspectRatio: FALLBACK_ASPECT_RATIO_CSS,
      naturalWidth: undefined
    }
  }
  const ratio = Math.min(
    MAX_ASPECT_RATIO,
    Math.max(MIN_ASPECT_RATIO, width / height)
  )
  return {
    ratio,
    aspectRatio:
      ratio === width / height ? `${width} / ${height}` : String(ratio),
    naturalWidth: width
  }
}

// Sub-pixel slack for the counter's "card has reached the left edge" test.
const COUNTER_EDGE_TOLERANCE = 4

// The 0-based card the 1-based position counter names. At the end of the strip
// it is the last card, so the counter reads N / N exactly when the Next arrow
// is disabled. Otherwise it is the first card whose left edge has reached the
// viewport's left edge: a card still partly scrolled off to the left counts as
// passed.
const getActivePosition = (strip: HTMLElement) => {
  const children = Array.from(strip.children) as HTMLElement[]
  const last = Math.max(0, children.length - 1)
  const maxScrollLeft = strip.scrollWidth - strip.clientWidth
  if (strip.scrollLeft >= maxScrollLeft - SCROLL_EDGE_TOLERANCE) return last
  const index = children.findIndex(
    (child) => child.offsetLeft >= strip.scrollLeft - COUNTER_EDGE_TOLERANCE
  )
  return index === -1 ? last : index
}

const MEDIA_BOX_CLASS =
  'relative block cursor-zoom-in overflow-hidden border border-border/60 bg-muted/20'

const getStripItemCornerClass = (_index: number, _total: number) =>
  'rounded-none'
// One indicator for both shapes. The strip has always needed the inset outline
// (an outset ring is clipped by its own `overflow-x-auto`); the media box can
// also reach the frame's inner edge — the viewport edge below `md` — where a
// wide lone picture's right edge and every strip item mid-scroll sit flush to
// `main`'s `overflow-x-clip`, cutting an outset ring's outer edge. The inset
// outline is drawn over the opaque image (unlike an inset ring, which paints
// beneath it) and survives both.
const MEDIA_FOCUS_CLASS =
  'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring/50'
// The round control drawn over a media box: the gifv play/pause toggle and the
// Bluesky video poster's play mark.
const MEDIA_OVERLAY_BUTTON_CLASS =
  'z-10 flex size-8 items-center justify-center rounded-full bg-black/60 text-white transition-colors hover:bg-black/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 backdrop-blur-xs'
// The visual media row spans the owning feed frame's inner edges, including
// the area beneath the avatar. The offsets are relative to the row's
// containing block (the post's text column): 4.25rem is the 40px avatar plus
// its 12px gap plus the article's 16px inset; 1rem is that inset alone. A
// nested frame that adds horizontal padding (the content warning card)
// overrides both variables. Geometry is pinned by browser verification; see
// docs/architecture.md "Post media layout".
const MEDIA_BLEED_CLASS =
  '-ml-[var(--post-media-bleed-left,4.25rem)] -mr-[var(--post-media-bleed-right,1rem)]'
// The media column is the status message's column: the first card rests on the
// text's left edge and the scroll can only reach until the last card's right
// edge meets the text's right edge, while the full-bleed row still lets cards
// slide out to the frame edge mid-scroll. A wide lone picture spans that
// column; a narrow one keeps its own width on the left line.
// `pl`/`pr` set those two lines at rest and at the scroll end, and `scroll-pl`
// keeps a start-aligned card on the left line. Both distances are the left and
// right bleeds — the text column sits exactly that far inside the media row —
// so the content-warning and Explore overrides move them together.
const MEDIA_ITEM_INSET_CLASS =
  'pl-[var(--post-media-bleed-left,4.25rem)] pr-[var(--post-media-bleed-right,1rem)]'
const MEDIA_STRIP_SNAP_INSET_CLASS =
  'scroll-pl-[var(--post-media-bleed-left,4.25rem)]'

/**
 * The text shown under a picture: its alt text, except a generated route
 * map's own alt text, which only says what the map already shows. Alt text
 * the owner wrote for the map still shows.
 */
const getCaption = (attachment: Attachment) => {
  const caption = attachment.name?.trim()
  return isGeneratedRouteMapName(caption) ? undefined : caption
}

interface CaptionProps {
  identity: string
  text: string
  tags: StatusNote['tags']
}

const Caption: FC<CaptionProps> = ({ identity, text, tags }) => {
  const [isExpanded, setIsExpanded] = useState(false)
  const [canExpand, setCanExpand] = useState(false)
  const captionRef = useRef<HTMLParagraphElement | null>(null)
  const captionId = useId()

  const measure = useCallback(() => {
    const element = captionRef.current
    if (!element) return
    const styles = window.getComputedStyle(element)
    const parsedLineHeight = Number.parseFloat(styles.lineHeight)
    const lineHeight = Number.isFinite(parsedLineHeight) ? parsedLineHeight : 21
    setCanExpand(element.scrollHeight > lineHeight * 3 + 1)
  }, [])

  useLayoutEffect(() => {
    setIsExpanded(false)
    setCanExpand(false)
  }, [identity, text])

  useLayoutEffect(() => {
    measure()
  }, [measure, isExpanded, identity, text])

  useEffect(() => {
    const element = captionRef.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [measure, identity, text])

  return (
    <div
      className="mt-2 select-text text-sm leading-relaxed text-muted-foreground"
      onClick={(event) => event.stopPropagation()}
    >
      <p
        ref={captionRef}
        id={captionId}
        className={cn(
          'break-words whitespace-pre-wrap',
          !isExpanded && 'line-clamp-3'
        )}
      >
        <CustomEmojiText text={text} tags={tags} />
      </p>
      {canExpand ? (
        <button
          type="button"
          aria-expanded={isExpanded}
          aria-controls={captionId}
          className="mt-1 cursor-pointer rounded-sm font-medium text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          onClick={(event) => {
            event.stopPropagation()
            setIsExpanded((expanded) => !expanded)
          }}
        >
          {isExpanded ? 'Show less' : 'Show more'}
        </button>
      ) : null}
    </div>
  )
}

interface PhotoCaptionProps {
  status: StatusNote
  attachment: Attachment
}

/**
 * Under a photo: its caption, and on a local post the Lifer line when the
 * photo is the first sighting of a species on its author's life list.
 */
const PhotoCaption: FC<PhotoCaptionProps> = ({ status, attachment }) => {
  const caption = getCaption(attachment)
  const lifer = useGalleryLifer(
    status.actorId,
    status.isLocalActor ? attachment.mediaId : null
  )
  const showCaption = caption && !(lifer && isCaptionOfLifer(caption, lifer))
  return (
    <>
      {showCaption ? (
        <Caption identity={attachment.id} text={caption} tags={status.tags} />
      ) : null}
      {lifer ? <LiferCaption lifer={lifer} /> : null}
    </>
  )
}

const isAnimationAttachment = (attachment: Attachment) =>
  attachment.playbackType === 'gifv' || attachment.mediaType === 'image/gif'

// An ordinary video — not a looping gifv, which is an animation. It plays in
// the post with the player's own controls, as the design's Attachments board
// draws it, instead of being a picture that opens the lightbox.
const isVideoAttachment = (attachment: Attachment) =>
  attachment.mediaType.startsWith('video') && !isAnimationAttachment(attachment)

interface VideoCardProps {
  attachment: Attachment
  className?: string
  style?: CSSProperties
  mediaClassName?: string
  loading?: 'lazy' | 'eager'
}

// The same box a picture gets (size, corners, border), with a `<video controls>`
// inside it. It is a plain `div`, never a `button`: the controls are
// interactive content, and a button around them would swallow every press.
// Presses stop here like every other control in a post, so playing a video never
// doubles as a click on whatever surface embeds the post.
const VideoCard: FC<VideoCardProps> = ({
  attachment,
  className,
  style,
  mediaClassName,
  loading
}) => (
  <div
    className={cn(MEDIA_BOX_CLASS, 'cursor-auto', className)}
    style={style}
    onClick={(event) => event.stopPropagation()}
  >
    <Media
      className={mediaClassName}
      attachment={attachment}
      loading={loading}
      showVideoControl
    />
  </div>
)

interface AnimationCardProps {
  attachment: Attachment
  onOpen: (event: MouseEvent) => void
  label: string
  className?: string
  style?: CSSProperties
  mediaClassName?: string
  loading?: 'lazy' | 'eager'
}

const AnimationCard: FC<AnimationCardProps> = ({
  attachment,
  onOpen,
  label,
  className,
  style,
  mediaClassName,
  loading
}) => {
  const [manuallyPaused, setManuallyPaused] = useState<boolean | null>(null)
  const [isPlaying, setIsPlaying] = useState(false)

  const togglePlay = (event: MouseEvent) => {
    event.stopPropagation()
    setManuallyPaused(isPlaying)
  }

  return (
    <div className={cn(MEDIA_BOX_CLASS, className)} style={style}>
      <Media
        className={mediaClassName}
        attachment={attachment}
        loading={loading}
        allowAutoplay={true}
        manuallyPaused={manuallyPaused}
        onPlayStateChange={setIsPlaying}
      />
      <button
        type="button"
        onClick={onOpen}
        aria-label={label}
        className={cn(
          'absolute inset-0 h-full w-full cursor-zoom-in rounded-[inherit]',
          MEDIA_FOCUS_CLASS
        )}
      />
      <button
        type="button"
        onClick={togglePlay}
        aria-label={isPlaying ? 'Pause animation' : 'Play animation'}
        className={cn(
          'absolute bottom-2 left-2 cursor-pointer',
          MEDIA_OVERLAY_BUTTON_CLASS
        )}
      >
        {isPlaying ? (
          <Pause className="size-4 fill-current" aria-hidden="true" />
        ) : (
          <Play className="size-4 fill-current ml-0.5" aria-hidden="true" />
        )}
      </button>
    </div>
  )
}

// A Bluesky video: its thumbnail in the same box a picture gets, with a play
// mark. Tapping it plays the video in place with the browser's controls (see
// `useBlueskyVideoPlayback`); it never opens the in-app media viewer. When the
// video cannot play here, the poster links to the post on Bluesky instead.
const isBlueskyVideoPoster = (attachment: Attachment, status: Status) =>
  status.network === 'bluesky' &&
  attachment.mediaType === BLUESKY_VIDEO_MEDIA_TYPE &&
  Boolean(attachment.thumbnailUrl)

interface BlueskyVideoPosterProps {
  attachment: Attachment
  href: string
  className?: string
  style?: CSSProperties
  mediaClassName?: string
  loading?: 'lazy' | 'eager'
  revealImmediately?: boolean
}

const BlueskyVideoPoster: FC<BlueskyVideoPosterProps> = ({
  attachment,
  href,
  className,
  style,
  mediaClassName,
  loading,
  revealImmediately
}) => {
  const alt = attachment.name?.trim()
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const linkRef = useRef<HTMLAnchorElement | null>(null)
  const [playing, setPlaying] = useState(false)
  // A playlist off the Bluesky video host is never played: it is a link from
  // the start rather than a play button that turns into one.
  const playable = isBlueskyVideoPlaylistUrl(attachment.url)
  const failed =
    useBlueskyVideoPlayback(videoRef, attachment.url, playing) || !playable
  // The tapped poster button is gone, and so is the video once it fails: keep
  // keyboard focus on what took its place. Focus left on the page (it fell to
  // the body with the removed video) moves to the link; focus the viewer has
  // since taken elsewhere stays there.
  useEffect(() => {
    if (!playing) return
    if (!failed) {
      videoRef.current?.focus()
      return
    }
    const active = document.activeElement
    if (!active || active === document.body) {
      linkRef.current?.focus({ preventScroll: true })
    }
  }, [playing, failed])

  const poster = (
    <>
      <Media
        className={mediaClassName}
        attachment={attachment}
        loading={loading}
        revealImmediately={revealImmediately}
      />
      <span
        aria-hidden="true"
        className={cn(
          'absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2',
          MEDIA_OVERLAY_BUTTON_CLASS
        )}
      >
        <Play className="size-4 fill-current ml-0.5" aria-hidden="true" />
      </span>
    </>
  )

  if (failed) {
    return (
      <a
        ref={linkRef}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={
          alt ? `Play video on Bluesky: ${alt}` : 'Play video on Bluesky'
        }
        className={cn(
          MEDIA_BOX_CLASS,
          // The box's zoom cursor belongs to the viewer; this is a link.
          'cursor-pointer!',
          MEDIA_FOCUS_CLASS,
          className
        )}
        style={style}
        onClick={(event) => event.stopPropagation()}
      >
        {poster}
      </a>
    )
  }

  if (playing) {
    return (
      <div
        className={cn(MEDIA_BOX_CLASS, 'cursor-auto bg-black', className)}
        style={style}
        onClick={(event) => event.stopPropagation()}
      >
        <video
          ref={videoRef}
          className={cn(mediaClassName, 'object-contain', MEDIA_FOCUS_CLASS)}
          poster={attachment.thumbnailUrl ?? undefined}
          controls
          playsInline
          preload="none"
          aria-label={alt || 'Video'}
        />
      </div>
    )
  }

  return (
    <button
      type="button"
      aria-label={alt ? `Play video: ${alt}` : 'Play video'}
      className={cn(
        MEDIA_BOX_CLASS,
        // The box's zoom cursor belongs to the viewer; this plays in place.
        'cursor-pointer!',
        MEDIA_FOCUS_CLASS,
        className
      )}
      style={style}
      onClick={(event) => {
        event.stopPropagation()
        setPlaying(true)
      }}
    >
      {poster}
    </button>
  )
}

// The attachment `Attachments` hands the first-visible-media priority to: the
// first picture, when it is an ordinary image (not a video or an animation).
// Exported so a feed can pick the row that will actually spend the priority.
export const getPrioritizedAttachment = (
  attachments: Attachment[]
): Attachment | undefined => {
  const first = attachments.find(isVisualAttachment)
  if (!first || isAnimationAttachment(first) || isVideoAttachment(first)) {
    return undefined
  }
  return first
}

export type MediaCoverReason = { label: string; detail: string }

interface MediaCoverProps {
  cover: MediaCoverReason
  first?: Attachment
  onShow: () => void
}

// What stands in for a post's media until the viewer chooses Show: the first
// picture blurred under a dark scrim (its blurhash when it has one), the reason
// and a Show button. The media itself is not rendered, so it cannot be opened
// or played, and its captions wait too.
const MediaCover: FC<MediaCoverProps> = ({ cover, first, onShow }) => {
  const aspectRatio = first ? getMediaGeometry(first).aspectRatio : '16 / 9'
  return (
    <div className={cn('mt-3', MEDIA_BLEED_CLASS, MEDIA_ITEM_INSET_CLASS)}>
      <div
        className="relative flex max-h-[420px] min-h-44 w-full items-center justify-center overflow-hidden border border-border/60 bg-muted/20"
        style={{ aspectRatio }}
      >
        {first?.blurhash ? (
          <BlurhashCanvas
            blurhash={first.blurhash}
            className="absolute inset-0 size-full"
          />
        ) : first &&
          (first.thumbnailUrl || first.mediaType.startsWith('image')) ? (
          // Blurred, a picture shows nothing but its colours.
          <img
            src={first.thumbnailUrl || first.url}
            alt=""
            aria-hidden="true"
            className="absolute inset-0 size-full scale-125 object-cover blur-[36px]"
          />
        ) : null}
        <div className="absolute inset-0 bg-black/55" aria-hidden="true" />
        <div className="relative flex flex-col items-center gap-1 px-4 py-6 text-center text-white">
          <EyeOff className="mb-1 size-6" aria-hidden="true" />
          <p className="text-sm font-semibold">{cover.label}</p>
          <p className="text-xs">{cover.detail}</p>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="mt-2"
            onClick={(event) => {
              event.stopPropagation()
              onShow()
            }}
          >
            Show
          </Button>
        </div>
      </div>
    </div>
  )
}

interface Props {
  status: Status
  onMediaSelected: OnMediaSelectedHandle
  /**
   * Why this viewer's media waits behind a cover (lib/utils/postModeration.ts),
   * or null. Show reveals it for this view only.
   */
  cover?: MediaCoverReason | null
  /**
   * The first picture is likely the page's largest contentful paint: load it
   * revealed without the hydration fade (eager only where it would otherwise
   * be lazy). Only that one image; the rest stay lazy.
   */
  prioritizeMedia?: boolean
}

export const Attachments: FC<Props> = ({
  status,
  onMediaSelected,
  cover = null,
  prioritizeMedia = false
}) => {
  const [revealed, setRevealed] = useState(false)
  const attachments = useMemo(
    () => (status.type === StatusType.enum.Note ? status.attachments : []),
    [status]
  )
  const pictures = useMemo(
    () => attachments.filter(isVisualAttachment),
    [attachments]
  )
  const prioritizedId = prioritizeMedia
    ? getPrioritizedAttachment(pictures)?.id
    : undefined
  const players = useMemo(
    () => attachments.filter(isAudibleAttachment),
    [attachments]
  )
  const items = useMemo(
    () =>
      pictures.map((attachment) => ({
        attachment,
        width: Math.max(
          160,
          Math.round(STRIP_ROW_HEIGHT * getMediaGeometry(attachment).ratio)
        )
      })),
    [pictures]
  )
  const stripContentKey = items.map((item) => item.width).join(',')
  const strip = useMediaStripScroll(stripContentKey)
  const { canScrollLeft, canScrollRight } = strip
  const [activeIndex, setActiveIndex] = useState(0)
  const stripElement = useRef<HTMLDivElement | null>(null)
  const setStripElement = useCallback(
    (element: HTMLDivElement | null) => {
      stripElement.current = element
      strip.ref(element)
    },
    [strip.ref]
  )
  const syncActiveIndex = useCallback(() => {
    const element = stripElement.current
    if (element) setActiveIndex(getActivePosition(element))
  }, [])
  // Scrolling updates the counter itself; these cover the layout changing under
  // a still strip (edited widths, a resized column) that a scroll event misses.
  useEffect(() => {
    syncActiveIndex()
  }, [syncActiveIndex, stripContentKey, canScrollLeft, canScrollRight])
  useEffect(() => {
    window.addEventListener('resize', syncActiveIndex)
    return () => window.removeEventListener('resize', syncActiveIndex)
  }, [syncActiveIndex])
  if (status.type !== StatusType.enum.Note) return null
  if (!pictures.length && !players.length) return null
  if (cover && !revealed) {
    return (
      <MediaCover
        cover={cover}
        first={pictures[0]}
        onShow={() => setRevealed(true)}
      />
    )
  }

  const openMedia = (index: number) => (event: MouseEvent) => {
    event.stopPropagation()
    onMediaSelected(pictures, index)
  }

  const mediaLabel = (attachment: Attachment, index: number) =>
    attachment.name
      ? `Open media: ${attachment.name}`
      : `Open media ${index + 1}`

  const audioPlayers = players.length ? (
    <div className="mt-3 flex flex-col items-start gap-2">
      {players.map((attachment) => (
        <Media
          key={attachment.id}
          className="w-full max-w-80"
          attachment={attachment}
        />
      ))}
    </div>
  ) : null

  if (pictures.length === 1) {
    const attachment = pictures[0]
    const { ratio, aspectRatio, naturalWidth } = getMediaGeometry(attachment)
    const width = Math.max(
      MIN_MEDIA_WIDTH,
      Math.min(
        naturalWidth ?? Number.POSITIVE_INFINITY,
        Math.round(SINGLE_MAX_HEIGHT * ratio)
      )
    )
    const isAnimation = isAnimationAttachment(attachment)
    return (
      <>
        <div
          className={cn(
            'mt-3 flex flex-col justify-start',
            MEDIA_BLEED_CLASS,
            MEDIA_ITEM_INSET_CLASS
          )}
        >
          {isAnimation ? (
            <AnimationCard
              attachment={attachment}
              onOpen={openMedia(0)}
              label={mediaLabel(attachment, 0)}
              className="rounded-none"
              style={{ aspectRatio, width: `min(100%, ${width}px)` }}
              mediaClassName="h-full w-full object-cover rounded-none"
            />
          ) : isVideoAttachment(attachment) ? (
            <VideoCard
              attachment={attachment}
              className="rounded-none"
              style={{ aspectRatio, width: `min(100%, ${width}px)` }}
              mediaClassName="h-full w-full object-contain rounded-none"
            />
          ) : isBlueskyVideoPoster(attachment, status) ? (
            <BlueskyVideoPoster
              attachment={attachment}
              href={status.url}
              className="rounded-none"
              style={{ aspectRatio, width: `min(100%, ${width}px)` }}
              mediaClassName="h-full w-full object-cover rounded-none"
              revealImmediately={attachment.id === prioritizedId}
            />
          ) : (
            <button
              type="button"
              onClick={openMedia(0)}
              aria-label={mediaLabel(attachment, 0)}
              className={cn(MEDIA_BOX_CLASS, MEDIA_FOCUS_CLASS, 'rounded-none')}
              style={{ aspectRatio, width: `min(100%, ${width}px)` }}
            >
              <Media
                className="h-full w-full object-cover rounded-none"
                attachment={attachment}
                revealImmediately={attachment.id === prioritizedId}
              />
            </button>
          )}
          <PhotoCaption status={status} attachment={attachment} />
        </div>
        {audioPlayers}
      </>
    )
  }

  const overflowing = canScrollLeft || canScrollRight
  const showChrome = items.length >= 2 && overflowing
  const handleStripScroll = (event: UIEvent<HTMLDivElement>) => {
    strip.measure()
    setActiveIndex(getActivePosition(event.currentTarget))
  }
  const stripStyle: CSSProperties = {
    minHeight: STRIP_ROW_HEIGHT,
    scrollSnapType: STRIP_SNAP_TYPE
  }

  return (
    <>
      {items.length ? (
        <div className={cn('mt-3', MEDIA_BLEED_CLASS)}>
          <div className="relative">
            <div
              ref={setStripElement}
              onScroll={handleStripScroll}
              role="group"
              aria-label={`${items.length} media attachments${overflowing ? ', scroll for more' : ''}`}
              className={cn(
                'no-scrollbar relative flex gap-3 overflow-x-auto',
                MEDIA_ITEM_INSET_CLASS,
                MEDIA_STRIP_SNAP_INSET_CLASS
              )}
              style={stripStyle}
            >
              {items.map(({ attachment, width }, index) => {
                const cornerClass = getStripItemCornerClass(index, items.length)
                const isAnimation = isAnimationAttachment(attachment)
                return (
                  <div
                    key={attachment.id}
                    className="flex flex-none flex-col"
                    style={{ width, maxWidth: STRIP_ITEM_MAX_WIDTH }}
                  >
                    {isAnimation ? (
                      <AnimationCard
                        attachment={attachment}
                        onOpen={openMedia(index)}
                        label={mediaLabel(attachment, index)}
                        className={cn(
                          'h-[240px] w-full flex-none',
                          cornerClass
                        )}
                        style={{ scrollSnapAlign: 'start' }}
                        mediaClassName={cn(
                          'h-full w-full object-cover',
                          cornerClass
                        )}
                        loading="lazy"
                      />
                    ) : isVideoAttachment(attachment) ? (
                      <VideoCard
                        attachment={attachment}
                        className={cn(
                          'h-[240px] w-full flex-none',
                          cornerClass
                        )}
                        style={{ scrollSnapAlign: 'start' }}
                        mediaClassName={cn(
                          'h-full w-full object-contain',
                          cornerClass
                        )}
                        loading="lazy"
                      />
                    ) : isBlueskyVideoPoster(attachment, status) ? (
                      <BlueskyVideoPoster
                        attachment={attachment}
                        href={status.url}
                        className={cn(
                          'h-[240px] w-full flex-none',
                          cornerClass
                        )}
                        style={{ scrollSnapAlign: 'start' }}
                        mediaClassName={cn(
                          'h-full w-full object-cover',
                          cornerClass
                        )}
                        loading={
                          attachment.id === prioritizedId ? 'eager' : 'lazy'
                        }
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={openMedia(index)}
                        aria-label={mediaLabel(attachment, index)}
                        className={cn(
                          MEDIA_BOX_CLASS,
                          MEDIA_FOCUS_CLASS,
                          'h-[240px] w-full flex-none',
                          cornerClass
                        )}
                        style={{ scrollSnapAlign: 'start' }}
                      >
                        <Media
                          className={cn(
                            'h-full w-full object-cover',
                            cornerClass
                          )}
                          attachment={attachment}
                          loading={
                            attachment.id === prioritizedId ? 'eager' : 'lazy'
                          }
                          revealImmediately={attachment.id === prioritizedId}
                        />
                      </button>
                    )}
                    <PhotoCaption status={status} attachment={attachment} />
                  </div>
                )
              })}
            </div>
            {showChrome ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute right-2 top-2 rounded-sm bg-black/55 px-2 py-0.5 font-mono text-xs font-medium tabular-nums text-white"
              >
                {`${activeIndex + 1} / ${items.length}`}
              </span>
            ) : null}
            {showChrome ? (
              <MediaStripEdges
                canScrollLeft={canScrollLeft}
                canScrollRight={canScrollRight}
                onScrollByPage={strip.scrollByPage}
              />
            ) : null}
          </div>
        </div>
      ) : null}
      {audioPlayers}
    </>
  )
}
