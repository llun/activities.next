'use client'

import {
  AtSign,
  Ban,
  Check,
  Code,
  ExternalLink,
  Folder,
  Globe,
  Languages,
  Link as LinkIcon,
  Lock,
  Mail,
  MessageSquareQuote,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Repeat2,
  RotateCw,
  Trash2,
  TriangleAlert,
  Unlock,
  Users,
  VolumeX
} from 'lucide-react'
import dynamic from 'next/dynamic'
import { useRouter } from 'next/navigation'
import {
  ElementType,
  FC,
  Fragment,
  ReactNode,
  RefObject,
  useEffect,
  useId,
  useRef,
  useState
} from 'react'

import {
  getRelationship,
  getStatusById,
  pinStatus,
  retryBlueskyCrosspost,
  setStatusBookmarkFolder,
  unblock,
  unmute,
  unpinStatus,
  updateFollowPreferences,
  updateStatusInteractionPolicy,
  updateStatusVisibility
} from '@/lib/client'
import {
  forgetListPlaces,
  updateListPlaces
} from '@/lib/client/listPlaceChanges'
import {
  loadLinkedBlueskyAccount,
  useLinkedBlueskyAccount
} from '@/lib/components/bluesky/blueskyAccountStore'
import { NewBookmarkFolderDialog } from '@/lib/components/bookmarks/NewBookmarkFolderDialog'
import {
  loadBookmarkFolders,
  useBookmarkFolders
} from '@/lib/components/bookmarks/bookmarkFolderStore'
import { getActorIdMention } from '@/lib/components/posts/actor'
import { LazyChunkBoundary } from '@/lib/components/posts/lazy-chunk-boundary'
import { withBookmarkChange } from '@/lib/components/posts/statusArray'
import { useTranslationContext } from '@/lib/components/posts/translation-context'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/lib/components/ui/dropdown-menu'
import { FOCUS_RING_CLASS } from '@/lib/components/ui/focusRing'
import { MAX_PINNED_STATUSES } from '@/lib/services/mastodon/constants'
import { getEffectiveQuoteApprovalPolicy } from '@/lib/services/quotes/quotePolicy'
import type {
  EditableStatus,
  QuoteApprovalPolicy,
  Status,
  StatusNote,
  StatusPoll
} from '@/lib/types/domain/status'
import { isBlueskyStatus } from '@/lib/types/domain/statusHelpers'
import type { Relationship as MastodonRelationship } from '@/lib/types/mastodon/account/relationship'
import { cn } from '@/lib/utils'
import { BLUESKY_EDIT_WINDOW_MS } from '@/lib/utils/blueskyEditEligibility'
import { BLUESKY_PROFILE_PREFIX } from '@/lib/utils/blueskyId'
import {
  MastodonVisibility,
  getStatusVisibility
} from '@/lib/utils/getVisibility'
import {
  VISIBILITY_HINTS,
  VISIBILITY_LABELS,
  VISIBILITY_ORDER
} from '@/lib/utils/visibilityText'

import { BlockDialog, DeleteDialog, MuteDialog } from './post-menu-dialogs'

// The report dialog and its rule picker load the first time a post is
// reported, so they stay out of every post list's first-load bundle.
const ReportDialog = dynamic(
  () => import('./report-dialog').then((module) => module.ReportDialog),
  { ssr: false }
)

// The embed dialog loads the first time a post is embedded, with the pure-JS
// digest it may need for a post that has no publicId.
const EmbedPostDialog = dynamic(
  () => import('./embed-post-dialog').then((module) => module.EmbedPostDialog),
  { ssr: false }
)

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname || undefined
  } catch {
    return undefined
  }
}

const VISIBILITY_ICONS: Record<MastodonVisibility, ReactNode> = {
  public: <Globe className="mt-0.5 size-4" />,
  unlisted: <Unlock className="mt-0.5 size-4" />,
  private: <Lock className="mt-0.5 size-4" />,
  direct: <Mail className="mt-0.5 size-4" />
}

// Names and hints come from the one shared wording (`visibilityText.ts`).
const VISIBILITY_OPTIONS = VISIBILITY_ORDER.map((value) => ({
  value,
  label: VISIBILITY_LABELS[value],
  hint: VISIBILITY_HINTS[value],
  icon: VISIBILITY_ICONS[value]
}))

const QUOTE_POLICY_OPTIONS: {
  value: QuoteApprovalPolicy
  label: string
  icon: ReactNode
}[] = [
  { value: 'public', label: 'Anyone', icon: <Globe className="size-4" /> },
  {
    value: 'followers',
    label: 'Followers',
    icon: <Users className="size-4" />
  },
  { value: 'nobody', label: 'No one', icon: <Ban className="size-4" /> }
]

type ActiveDialog =
  | 'mute'
  | 'block'
  | 'report'
  | 'delete'
  | 'new-bookmark-folder'
  | 'embed'
  | null

/**
 * One choice inside a `PostMenuExtraItem`'s submenu — a pick-one list, so it
 * carries `checked` rather than a pressed state. `trailing` is the muted value
 * shown at the row's right edge (a gear's lifetime distance, say), which is
 * what tells two similarly-named entries apart at a glance.
 */
export interface PostMenuExtraSubItem {
  key: string
  label: string
  checked: boolean
  trailing?: string
  disabled?: boolean
  /** Renders the label muted — for a "none of them" row. */
  muted?: boolean
  onSelect: () => void
}

interface PostMenuExtraItemBase {
  key: string
  icon: ReactNode
  label: string
  /**
   * A menu item has none of the busy styling the button it replaces had, so an
   * action whose own write is in flight has to say so here instead.
   */
  disabled?: boolean
  /**
   * Belongs to the whole block the bar serves, not to the post the menu acts
   * on (the combined post's "Show as separate posts"). Only matters with
   * `scopeLabels`, which lifts these into a section of their own.
   */
  group?: boolean
}

/** An extra item that runs one action. */
export interface PostMenuExtraActionItem extends PostMenuExtraItemBase {
  items?: never
  onSelect: () => void
  /**
   * Run the action once the menu has fully closed, and let it keep focus.
   * Radix restores focus to the ⋯ trigger as the menu unmounts, which would
   * otherwise land *after* an overlay's own autofocus and steal it back.
   */
  deferUntilClosed?: boolean
}

/**
 * An extra item that opens a submenu of choices, built on the same
 * `DropdownMenuSub` as "Change visibility" below. The two shapes are a union
 * rather than one type with optional halves so that a submenu with a stray
 * `onSelect` — an action that would never run, since a submenu trigger only
 * opens its submenu — is a type error instead of dead code.
 */
export interface PostMenuExtraSubmenuItem extends PostMenuExtraItemBase {
  items: PostMenuExtraSubItem[]
  onSelect?: never
  deferUntilClosed?: never
}

/**
 * An action the row could not fit and handed to the menu (bookmark, react), or
 * one a surface adds for a post only it knows about (the fitness activity
 * detail's "Change gear"). They render above the menu's own items, matching the
 * design system.
 *
 * This can only ADD to the action set — there is deliberately no way to remove
 * or replace one of the menu's own items, because a post offers the same
 * actions on every surface (see **Status Posts & Actions** in docs/mastodon-api-compatibility.md).
 */
export type PostMenuExtraItem =
  PostMenuExtraActionItem | PostMenuExtraSubmenuItem

interface Props {
  // Always the resolved note/poll (Announce statuses are unwrapped by the
  // caller), so url / to / cc are always present.
  status: StatusNote | StatusPoll
  isOwner: boolean
  canEdit: boolean
  /**
   * The post is shown as pinned (the profile's pinned list), so the menu
   * starts from that instead of reading it. The read cannot tell for a direct
   * post: the API omits `pinned` on a post that is not pinnable.
   */
  isPinned?: boolean
  /**
   * Lets the caller anchor an overlay to the ⋯ trigger — the reaction picker
   * uses it when the row is compact and the picker is opened from this menu.
   */
  triggerRef?: RefObject<HTMLButtonElement | null>
  extraItems?: PostMenuExtraItem[]
  /** The menu just opened; lets the row warm up whatever an item will mount. */
  onMenuOpen?: () => void
  /** Layout classes from the row that owns the menu (e.g. `ml-auto`). */
  className?: string
  /** Classes for the ⋯ trigger, to size it for a denser row (e.g. `size-6`). */
  triggerClassName?: string
  /** Names the post when the row's buttons act on different ones. */
  targetLabel?: string
  /**
   * For the menu of a bar that serves several posts: a heading over the
   * `group` extra items and one over the items that act on this post only
   * (Quote, Edit, Copy link, Report, …), so the scope of each is announced.
   */
  scopeLabels?: { group: string; post: string }
  /**
   * Who reposted the post, when the row shows someone else's repost: the menu
   * then offers to hide (or show again) that account's reposts in Home, as
   * long as the viewer follows it.
   */
  repostedBy?: { actorId: string; name: string }
  /**
   * The signed-in viewer's actor id, which the bookmark folders belong to.
   * Without it the menu offers no "Bookmark folder".
   */
  viewerId?: string
  /**
   * Whether the viewer has bookmarked the post, when the row owns that state
   * (its Bookmark button). Without it the menu goes by the status and its own
   * filings.
   */
  isBookmarked?: boolean
  onReply?: (status: Status) => void
  onEdit?: (status: EditableStatus) => void
  onQuote?: (status: Status) => void
  onPostDeleted?: (status: Status) => void
  /** "Bookmark folder" filed the post (bookmarking it if needed); null is unfiled. */
  onBookmarkFolderChanged?: (
    status: StatusNote | StatusPoll,
    folderId: string | null
  ) => void
}

// Responsive "more actions" (⋯) overflow menu shown at the end of a post's
// action row. Own posts get authoring actions (Edit · Change visibility · Copy
// link · Delete); other actors' posts get relationship actions (Mention · Mute
// · Block · Copy link · Open original · Report). Built on the shared Radix
// DropdownMenu, which portals to the body and handles Escape / outside-click,
// so it renders an anchored popover on every breakpoint (matching the design
// system's section dropdowns). Confirmation dialogs live in ./post-menu-dialogs.
export const PostMenu: FC<Props> = ({
  status,
  isOwner,
  canEdit,
  isPinned: knownPinned = false,
  triggerRef,
  extraItems,
  onMenuOpen,
  className,
  triggerClassName,
  targetLabel,
  scopeLabels,
  viewerId,
  repostedBy,
  isBookmarked: rowBookmarked,
  onReply,
  onEdit,
  onQuote,
  onPostDeleted,
  onBookmarkFolderChanged
}) => {
  const router = useRouter()
  const translation = useTranslationContext()
  const [menuOpen, setMenuOpen] = useState(false)
  const deferredSelectRef = useRef<(() => void) | null>(null)
  const ownButtonRef = useRef<HTMLButtonElement>(null)
  const menuButtonRef = triggerRef ?? ownButtonRef
  const [dialog, setDialog] = useState<ActiveDialog>(null)
  // Mounted from the first report on, so it can animate closed.
  const [reportMounted, setReportMounted] = useState(false)
  // The same for the embed dialog.
  const [embedMounted, setEmbedMounted] = useState(false)
  const [relationship, setRelationship] = useState<MastodonRelationship | null>(
    null
  )
  const [relationshipLoaded, setRelationshipLoaded] = useState(false)
  // The viewer's follow of whoever reposted the post, for Hide reposts.
  const [reposterRelationship, setReposterRelationship] =
    useState<MastodonRelationship | null>(null)
  const [reposterSaving, setReposterSaving] = useState(false)
  const [copied, setCopied] = useState(false)
  // Failure feedback for the direct (non-dialog) menu actions — unmute,
  // unblock, change visibility — which close the menu and so have no dialog to
  // surface an error in. Auto-dismisses.
  const [actionError, setActionError] = useState<string | null>(null)

  const targetActorId = status.actorId
  const isBluesky = isBlueskyStatus(status)
  const linkedBlueskyAccount = useLinkedBlueskyAccount(
    isBluesky ? viewerId : undefined
  )
  const isOwnBlueskyPost =
    isBluesky &&
    Boolean(linkedBlueskyAccount?.did) &&
    status.actorId === `${BLUESKY_PROFILE_PREFIX}${linkedBlueskyAccount?.did}`
  // Bluesky hydrates `blueskyOwnEdit` only while it may still take the post's
  // one edit (its first five minutes, nothing edited yet): the item is offered
  // exactly then, and the composer edits the post itself rather than a copy.
  const blueskyOwnEdit = status.blueskyOwnEdit
  const canEditOwnBlueskyPost = Boolean(
    onEdit &&
    isOwnBlueskyPost &&
    blueskyOwnEdit &&
    blueskyOwnEdit.editState === null &&
    status.edits.length === 0 &&
    Date.now() < blueskyOwnEdit.editWindowStart + BLUESKY_EDIT_WINDOW_MS
  )
  const actorName =
    status.actor?.name ||
    status.actor?.username ||
    getActorIdMention(status.actorId, status.url)
  const mention = getActorIdMention(status.actorId, status.url)
  const statusUrl = status.url || status.id
  const showOpenOriginal = !status.isLocalActor && Boolean(statusUrl)
  // A post from another fediverse server can be reported there too.
  const reportForwardDomain =
    status.isLocalActor || isBluesky
      ? undefined
      : status.actor?.domain || hostOf(status.actorId)

  // A Bluesky author's handle (an unverified one is stored as the DID).
  const blueskyHandle =
    isBluesky &&
    status.actor?.username &&
    !status.actor.username.startsWith('did:')
      ? status.actor.username
      : undefined

  const [visibility, setVisibility] = useState<MastodonVisibility>(
    getStatusVisibility(status)
  )
  const [visibilitySaving, setVisibilitySaving] = useState(false)
  // Only a post this server hosts and anyone may read has an embed card
  // (/embed/@user/<id> 404s for anything else): local, public or unlisted,
  // not a Bluesky post, and by an author who has not moved away. (The card
  // also 404s for a suspended, disabled or unconfirmed author, a state the
  // client's status does not carry.)
  const canEmbed =
    Boolean(status.isLocalActor) &&
    !isBluesky &&
    Boolean(status.actor) &&
    !status.actor?.movedTo &&
    (visibility === 'public' || visibility === 'unlisted')
  const [quotePolicy, setQuotePolicy] = useState<QuoteApprovalPolicy>(
    getEffectiveQuoteApprovalPolicy(status)
  )
  const [quotePolicySaving, setQuotePolicySaving] = useState(false)

  // The owner's cross-post of this post to Bluesky (only the owner gets it).
  const [crosspost, setCrosspost] = useState(status.blueskyCrosspost ?? null)
  const [crosspostRetrying, setCrosspostRetrying] = useState(false)
  const [crosspostRetryError, setCrosspostRetryError] = useState<string | null>(
    null
  )
  useEffect(() => {
    setCrosspost(status.blueskyCrosspost ?? null)
  }, [status.blueskyCrosspost])

  // Whether the owner has pinned this post is read when the menu opens; the
  // item stays disabled until then so it never offers the wrong action.
  const [isPinned, setIsPinned] = useState(knownPinned)
  const [pinnedLoaded, setPinnedLoaded] = useState(knownPinned)
  const [pinSaving, setPinSaving] = useState(false)

  // The viewer's private bookmark folder for this post. A filing bookmarks
  // the post too, so the menu tracks that as well when the row does not.
  const bookmarkFolders = useBookmarkFolders(viewerId)
  const [ownBookmarked, setOwnBookmarked] = useState(status.isActorBookmarked)
  const [bookmarkFolderId, setBookmarkFolderId] = useState<string | null>(
    status.bookmarkFolderId ?? null
  )
  const [bookmarkFolderSaving, setBookmarkFolderSaving] = useState(false)
  const isBookmarked = rowBookmarked ?? ownBookmarked

  // Follow the status when the feed updates it. An unbookmarked status has no
  // folder; a bookmarked one without a folder field says nothing new (a feed
  // that only flipped `isActorBookmarked` after this menu filed it), so the
  // folder this menu knows is kept.
  useEffect(() => {
    setOwnBookmarked(status.isActorBookmarked)
    if (!status.isActorBookmarked) setBookmarkFolderId(null)
    else if (status.bookmarkFolderId !== undefined) {
      setBookmarkFolderId(status.bookmarkFolderId)
    }
  }, [status.isActorBookmarked, status.bookmarkFolderId])

  // Removing the bookmark drops its folder; bookmarking again starts unfiled.
  useEffect(() => {
    if (rowBookmarked === false) setBookmarkFolderId(null)
  }, [rowBookmarked])

  useEffect(() => {
    if (!copied) return
    const timeoutId = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timeoutId)
  }, [copied])

  useEffect(() => {
    if (!actionError) return
    const timeoutId = setTimeout(() => setActionError(null), 4000)
    return () => clearTimeout(timeoutId)
  }, [actionError])

  const loadRelationship = async () => {
    if (isOwner || isOwnBlueskyPost || relationshipLoaded) return
    try {
      const next = await getRelationship({ targetActorId })
      if (next) {
        setRelationship(next)
        // Only mark as loaded once we actually have a relationship, so a failed
        // fetch retries on the next open instead of leaving the menu showing the
        // wrong Mute/Block (vs. Unmute/Unblock) state forever.
        setRelationshipLoaded(true)
      }
    } catch {
      // Leave relationshipLoaded false so the next menu open retries.
    }
  }

  const loadReposterRelationship = async () => {
    // A Bluesky follow keeps no repost setting here.
    if (
      !repostedBy ||
      reposterRelationship ||
      repostedBy.actorId.startsWith(BLUESKY_PROFILE_PREFIX)
    ) {
      return
    }
    try {
      const next = await getRelationship({ targetActorId: repostedBy.actorId })
      if (next) setReposterRelationship(next)
    } catch {
      // Left unloaded, so the next menu open retries.
    }
  }

  const handleReposterRepostsToggle = async () => {
    if (!repostedBy || !reposterRelationship || reposterSaving) return
    const showing = reposterRelationship.showing_reblogs !== false
    setReposterSaving(true)
    setActionError(null)
    try {
      setReposterRelationship(
        await updateFollowPreferences({
          targetActorId: repostedBy.actorId,
          reblogs: !showing
        })
      )
      // Home reads the setting, so a visible Home is stale now.
      router.refresh()
    } catch {
      setActionError(
        showing
          ? 'Could not hide reposts. Please try again.'
          : 'Could not show reposts. Please try again.'
      )
    } finally {
      setReposterSaving(false)
    }
  }

  const loadPinnedState = async () => {
    if (!isOwner || (pinnedLoaded && crosspost?.state !== 'pending')) return
    try {
      const next = await getStatusById(status.id)
      if (next) {
        if (!pinnedLoaded) {
          setIsPinned(Boolean(next.pinned))
          setPinnedLoaded(true)
        }
        if (next.bluesky_crosspost !== undefined) {
          setCrosspost(next.bluesky_crosspost)
          if (next.bluesky_crosspost?.state !== 'failed') {
            setCrosspostRetryError(null)
          }
        }
      }
    } catch {
      // Leave pinnedLoaded false so the next menu open retries.
    }
  }

  const copyLink = async () => {
    // navigator.clipboard is undefined in non-secure (HTTP) contexts.
    if (!navigator.clipboard) {
      setActionError('Copying links requires a secure (HTTPS) connection.')
      return
    }
    try {
      await navigator.clipboard.writeText(statusUrl)
      setCopied(true)
    } catch {
      setActionError("Couldn't copy the link. Please try again.")
    }
  }

  const handleVisibilityChange = async (next: MastodonVisibility) => {
    if (next === visibility || visibilitySaving) return
    const previous = visibility
    setVisibility(next)
    setVisibilitySaving(true)
    setActionError(null)
    const success = await updateStatusVisibility({
      statusId: status.id,
      visibility: next
    })
    setVisibilitySaving(false)
    if (!success) {
      setVisibility(previous)
      setActionError("Couldn't change post visibility. Please try again.")
      return
    }
    forgetListPlaces()
    if (previous === 'public' && next !== 'public') {
      setCrosspost(null)
      setCrosspostRetryError(null)
    }
  }

  const handleCrosspostRetry = async () => {
    if (crosspostRetrying) return
    setCrosspostRetrying(true)
    setCrosspostRetryError(null)
    try {
      setCrosspost(await retryBlueskyCrosspost(status.id))
    } catch (error) {
      setCrosspostRetryError(
        error instanceof Error && error.message
          ? error.message
          : "Couldn't retry posting to Bluesky."
      )
    } finally {
      setCrosspostRetrying(false)
    }
  }

  const handleQuotePolicyChange = async (next: QuoteApprovalPolicy) => {
    if (next === quotePolicy || quotePolicySaving) return
    const previous = quotePolicy
    setQuotePolicy(next)
    setQuotePolicySaving(true)
    setActionError(null)
    const updated = await updateStatusInteractionPolicy({
      statusId: status.id,
      quoteApprovalPolicy: next
    })
    setQuotePolicySaving(false)
    if (!updated) {
      setQuotePolicy(previous)
      setActionError(
        "Couldn't change who can quote this post. Please try again."
      )
      return
    }
    forgetListPlaces()
  }

  // Whether the post ended up in `folderId`. A failure shows the menu's own
  // error unless the caller (the new-folder dialog) shows it instead.
  const handleBookmarkFolderChange = async (
    folderId: string | null,
    { reportError = true }: { reportError?: boolean } = {}
  ): Promise<boolean> => {
    if (bookmarkFolderSaving) return false
    if (isBookmarked && folderId === bookmarkFolderId) return true
    setBookmarkFolderSaving(true)
    setActionError(null)
    const saved = await setStatusBookmarkFolder({
      statusId: status.id,
      folderId
    }).catch(() => false)
    setBookmarkFolderSaving(false)
    if (!saved) {
      if (reportError) {
        setActionError(
          "Couldn't save the post to that folder. Please try again."
        )
      }
      return false
    }
    updateListPlaces(status.id, (target) =>
      withBookmarkChange(target, true, folderId)
    )
    setOwnBookmarked(true)
    setBookmarkFolderId(folderId)
    onBookmarkFolderChanged?.(status, folderId)
    return true
  }

  const handleUnmute = async () => {
    setActionError(null)
    try {
      const next = await unmute({ targetActorId })
      if (!next) {
        setActionError('Failed to unmute account. Please try again.')
        return
      }
      setRelationship(next)
      router.refresh()
    } catch {
      setActionError('Failed to unmute account. Please try again.')
    }
  }

  const handleUnblock = async () => {
    setActionError(null)
    try {
      const next = await unblock({ targetActorId })
      if (!next) {
        setActionError('Failed to unblock account. Please try again.')
        return
      }
      setRelationship(next)
      router.refresh()
    } catch {
      setActionError('Failed to unblock account. Please try again.')
    }
  }

  const handlePinToggle = async () => {
    if (pinSaving) return
    setPinSaving(true)
    setActionError(null)
    try {
      const result = isPinned
        ? await unpinStatus({ statusId: status.id })
        : await pinStatus({ statusId: status.id })
      if (result.ok) {
        setIsPinned(!isPinned)
        setPinnedLoaded(true)
        router.refresh()
      } else {
        // The pin route answers the pin limit with a bare 422.
        setActionError(
          !isPinned && result.status === 422
            ? `You can pin up to ${MAX_PINNED_STATUSES} posts. Unpin one first.`
            : isPinned
              ? "Couldn't unpin post. Please try again."
              : "Couldn't pin post. Please try again."
        )
      }
    } catch {
      setActionError(
        isPinned
          ? "Couldn't unpin post. Please try again."
          : "Couldn't pin post. Please try again."
      )
    } finally {
      setPinSaving(false)
    }
  }

  const groupLabelId = useId()
  const visibilityTextId = useId()
  const postLabelId = useId()
  // With scope labels, everything under the "First post" heading is one
  // labelled group; without them the menu renders exactly as before.
  const PostSection: ElementType = scopeLabels ? DropdownMenuGroup : Fragment
  const postSectionProps = scopeLabels ? { 'aria-labelledby': postLabelId } : {}
  const groupItems = scopeLabels
    ? (extraItems ?? []).filter((item) => item.group)
    : []
  const postItems = (extraItems ?? []).filter(
    (item) => !groupItems.includes(item)
  )

  const renderExtraItem = (item: PostMenuExtraItem) =>
    item.items ? (
      <DropdownMenuSub key={item.key}>
        {/* The trigger takes the same `disabled` prop its rows do
                        — Radix routes `SubTrigger` through the very same
                        `MenuItemImpl` — and it needs it: a submenu whose every
                        row is disabled is still openable on its own, so an
                        owner mid-write would find a menu of choices none of
                        which respond. */}
        <DropdownMenuSubTrigger disabled={item.disabled}>
          {item.icon}
          {item.label}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="w-60">
          {item.items.map((subItem) => (
            <DropdownMenuItem
              key={subItem.key}
              disabled={subItem.disabled}
              // A pick-one list, like the visibility submenu below:
              // the check mark is decorative, so `aria-checked` is
              // the only thing announcing the current choice.
              role="menuitemradio"
              aria-checked={subItem.checked}
              onSelect={subItem.onSelect}
            >
              <span
                className={cn(
                  'flex-1 truncate',
                  subItem.muted && 'text-muted-foreground'
                )}
              >
                {subItem.label}
              </span>
              {subItem.trailing ? (
                <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                  {subItem.trailing}
                </span>
              ) : null}
              {subItem.checked ? (
                <Check className="size-4 shrink-0 text-primary" />
              ) : null}
            </DropdownMenuItem>
          ))}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    ) : (
      <DropdownMenuItem
        key={item.key}
        disabled={item.disabled}
        onSelect={() => {
          if (!item.deferUntilClosed) {
            item.onSelect()
            return
          }
          deferredSelectRef.current = item.onSelect
        }}
      >
        {item.icon}
        {item.label}
      </DropdownMenuItem>
    )

  return (
    <div
      className={cn('relative', className)}
      onClick={(e) => e.stopPropagation()}
    >
      {actionError ? (
        <span
          className="pointer-events-none absolute right-0 top-full z-10 mt-1 w-max max-w-[min(14rem,calc(100vw-2rem))] break-words rounded-md border border-overlay-border bg-background px-2 py-1 text-left text-xs text-destructive-text"
          data-row-overlay
          role="alert"
        >
          {actionError}
        </span>
      ) : null}
      <DropdownMenu
        open={menuOpen}
        onOpenChange={(open) => {
          setMenuOpen(open)
          if (open) {
            onMenuOpen?.()
            void loadRelationship()
            void loadReposterRelationship()
            void loadPinnedState()
            if (viewerId) {
              void loadBookmarkFolders(viewerId)
              if (isBluesky) void loadLinkedBlueskyAccount(viewerId)
            }
          }
        }}
      >
        <DropdownMenuTrigger asChild>
          <button
            ref={menuButtonRef}
            type="button"
            className={cn(
              'flex size-8 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground data-[state=open]:bg-muted data-[state=open]:text-foreground pointer-coarse:size-11',
              FOCUS_RING_CLASS,
              triggerClassName
            )}
            aria-label={
              targetLabel ? `More actions for ${targetLabel}` : 'More actions'
            }
          >
            <MoreHorizontal className="size-[18px]" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-60"
          onCloseAutoFocus={(event) => {
            const deferred = deferredSelectRef.current
            if (!deferred) return
            deferredSelectRef.current = null
            // The action opens its own surface and focuses it. Focus the ⋯
            // button first, so a dialog it opens gives focus back there.
            event.preventDefault()
            menuButtonRef.current?.focus()
            deferred()
          }}
        >
          {scopeLabels && groupItems.length > 0 ? (
            <>
              <DropdownMenuGroup aria-labelledby={groupLabelId}>
                <DropdownMenuLabel id={groupLabelId}>
                  {scopeLabels.group}
                </DropdownMenuLabel>
                {groupItems.map(renderExtraItem)}
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
            </>
          ) : null}
          <PostSection {...postSectionProps}>
            {scopeLabels ? (
              <DropdownMenuLabel id={postLabelId}>
                {scopeLabels.post}
              </DropdownMenuLabel>
            ) : null}
            {postItems.map(renderExtraItem)}
            {viewerId ? (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger disabled={bookmarkFolderSaving}>
                  <Folder className="size-4" />
                  Save to folder
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-60">
                  {[
                    { id: null, name: 'No folder' },
                    ...bookmarkFolders.folders
                  ].map((folder) => {
                    const checked =
                      isBookmarked && folder.id === bookmarkFolderId
                    return (
                      <DropdownMenuItem
                        key={folder.id ?? 'none'}
                        disabled={bookmarkFolderSaving}
                        // A pick-one list, like the visibility submenu below.
                        role="menuitemradio"
                        aria-checked={checked}
                        onSelect={() => {
                          void handleBookmarkFolderChange(folder.id)
                        }}
                      >
                        <span
                          className={cn(
                            'flex-1 truncate',
                            folder.id === null && 'text-muted-foreground'
                          )}
                        >
                          {folder.name}
                        </span>
                        {checked ? (
                          <Check className="size-4 shrink-0 text-primary" />
                        ) : null}
                      </DropdownMenuItem>
                    )
                  })}
                  {bookmarkFolders.status === 'loading' ||
                  bookmarkFolders.status === 'error' ? (
                    <DropdownMenuItem disabled>
                      {bookmarkFolders.status === 'loading'
                        ? 'Loading folders…'
                        : "Couldn't load folders"}
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    disabled={bookmarkFolderSaving}
                    onSelect={() => {
                      // The dialog takes focus, so it opens once the menu has
                      // handed focus back.
                      deferredSelectRef.current = () =>
                        setDialog('new-bookmark-folder')
                    }}
                  >
                    <Plus className="size-4" />
                    New folder…
                  </DropdownMenuItem>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ) : null}
            <DropdownMenuSeparator />
            {onQuote && (!isBluesky || linkedBlueskyAccount) ? (
              <>
                <DropdownMenuItem onSelect={() => onQuote(status)}>
                  <MessageSquareQuote className="size-4" />
                  Quote post
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            ) : null}
            {canEditOwnBlueskyPost ? (
              <>
                <DropdownMenuItem
                  onSelect={() => onEdit?.(status as EditableStatus)}
                >
                  <Pencil className="size-4" />
                  Edit post
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            ) : null}
            {isOwner ? (
              <>
                {canEdit && !isBluesky ? (
                  <DropdownMenuItem
                    onSelect={() => onEdit?.(status as EditableStatus)}
                  >
                    <Pencil className="size-4" />
                    Edit post
                  </DropdownMenuItem>
                ) : null}
                {/* A direct post cannot be pinned, but one pinned before it
                    became direct can still be unpinned. */}
                {visibility !== 'direct' || isPinned ? (
                  <DropdownMenuItem
                    disabled={pinSaving || !pinnedLoaded}
                    onSelect={() => {
                      void handlePinToggle()
                    }}
                  >
                    {isPinned ? (
                      <>
                        <PinOff className="size-4" />
                        Unpin from profile
                      </>
                    ) : (
                      <>
                        <Pin className="size-4" />
                        Pin to profile
                      </>
                    )}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    <Globe className="size-4" />
                    Change visibility
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="w-64 max-w-[90vw]">
                    {VISIBILITY_OPTIONS.map((option) => (
                      <DropdownMenuItem
                        key={option.value}
                        disabled={visibilitySaving}
                        onSelect={() => {
                          // Let the menu close on select so a failure's inline
                          // error isn't hidden behind the open (portaled) menu.
                          void handleVisibilityChange(option.value)
                        }}
                        className="items-start"
                        // Named by the visibility, described by its hint.
                        aria-labelledby={`${visibilityTextId}-${option.value}`}
                        aria-describedby={`${visibilityTextId}-${option.value}-hint`}
                      >
                        {option.icon}
                        <span className="min-w-0 flex-1">
                          <span
                            id={`${visibilityTextId}-${option.value}`}
                            className="block"
                          >
                            {option.label}
                          </span>
                          <span
                            id={`${visibilityTextId}-${option.value}-hint`}
                            className="block text-xs text-muted-foreground"
                          >
                            {option.hint}
                          </span>
                        </span>
                        {option.value === visibility ? (
                          <Check className="mt-0.5 size-4 text-primary" />
                        ) : null}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    <MessageSquareQuote className="size-4" />
                    Change who can quote
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="w-52">
                    {QUOTE_POLICY_OPTIONS.map((option) => (
                      <DropdownMenuItem
                        key={option.value}
                        disabled={quotePolicySaving}
                        onSelect={() => {
                          void handleQuotePolicyChange(option.value)
                        }}
                      >
                        {option.icon}
                        <span className="flex-1">{option.label}</span>
                        {option.value === quotePolicy ? (
                          <Check className="size-4 text-primary" />
                        ) : null}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                {crosspost?.state === 'posted' && crosspost.url ? (
                  <DropdownMenuItem asChild>
                    <a
                      href={crosspost.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <ExternalLink className="size-4" />
                      View on Bluesky
                    </a>
                  </DropdownMenuItem>
                ) : null}
                {crosspost?.state === 'pending' ? (
                  <DropdownMenuItem disabled>
                    <RotateCw className="size-4" />
                    Posting to Bluesky…
                  </DropdownMenuItem>
                ) : null}
                {crosspost?.state === 'failed' ? (
                  <>
                    <DropdownMenuLabel className="font-normal text-xs text-warning-text">
                      Not posted to Bluesky
                      {crosspost.error ? `: ${crosspost.error}` : ''}
                    </DropdownMenuLabel>
                    <DropdownMenuItem
                      disabled={crosspostRetrying}
                      onSelect={(event) => {
                        // Stays open to show the retry and its outcome.
                        event.preventDefault()
                        void handleCrosspostRetry()
                      }}
                    >
                      <RotateCw className="size-4" />
                      {crosspostRetrying
                        ? 'Retrying…'
                        : 'Retry posting to Bluesky'}
                    </DropdownMenuItem>
                    {crosspostRetryError ? (
                      <DropdownMenuLabel
                        role="alert"
                        className="font-normal text-xs text-destructive-text"
                      >
                        {crosspostRetryError}
                      </DropdownMenuLabel>
                    ) : null}
                  </>
                ) : null}
              </>
            ) : isOwnBlueskyPost ? null : (
              <>
                {/* Mentioning a Bluesky account is not supported yet. */}
                {isBluesky ? null : (
                  <DropdownMenuItem onSelect={() => onReply?.(status)}>
                    <AtSign className="size-4" />
                    <span
                      className="min-w-0 truncate"
                      title={`Mention ${mention}`}
                    >
                      Mention {mention}
                    </span>
                  </DropdownMenuItem>
                )}
                {relationship?.muting ? (
                  <DropdownMenuItem onSelect={() => void handleUnmute()}>
                    <VolumeX className="size-4" />
                    <span
                      className="min-w-0 truncate"
                      title={`Unmute ${actorName}`}
                    >
                      Unmute {actorName}
                    </span>
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem onSelect={() => setDialog('mute')}>
                    <VolumeX className="size-4" />
                    <span
                      className="min-w-0 truncate"
                      title={`Mute ${actorName}`}
                    >
                      Mute {actorName}
                    </span>
                  </DropdownMenuItem>
                )}
                {repostedBy && reposterRelationship?.following ? (
                  <DropdownMenuItem
                    disabled={reposterSaving}
                    onSelect={() => void handleReposterRepostsToggle()}
                  >
                    <Repeat2 className="size-4" />
                    <span
                      className="min-w-0 truncate"
                      title={`${reposterRelationship.showing_reblogs === false ? 'Show' : 'Hide'} reposts from ${repostedBy.name}`}
                    >
                      {reposterRelationship.showing_reblogs === false
                        ? 'Show'
                        : 'Hide'}{' '}
                      reposts from {repostedBy.name}
                    </span>
                  </DropdownMenuItem>
                ) : null}
                {relationship?.blocking ? (
                  <DropdownMenuItem onSelect={() => void handleUnblock()}>
                    <Ban className="size-4" />
                    <span
                      className="min-w-0 truncate"
                      title={`Unblock ${actorName}`}
                    >
                      Unblock {actorName}
                    </span>
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem onSelect={() => setDialog('block')}>
                    <Ban className="size-4" />
                    <span
                      className="min-w-0 truncate"
                      title={`Block ${actorName}`}
                    >
                      Block {actorName}
                    </span>
                  </DropdownMenuItem>
                )}
              </>
            )}

            {isOwnBlueskyPost ? null : <DropdownMenuSeparator />}
            {translation?.canManualTranslate && translation.state === 'idle' ? (
              <DropdownMenuItem
                onSelect={() => {
                  translation.request()
                }}
              >
                <Languages className="size-4" />
                Translate…
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              onSelect={(e) => {
                e.preventDefault()
                void copyLink()
              }}
            >
              {copied ? (
                <Check className="size-4 text-primary" />
              ) : (
                <LinkIcon className="size-4" />
              )}
              {copied ? 'Link copied' : 'Copy link to post'}
            </DropdownMenuItem>
            {canEmbed ? (
              <DropdownMenuItem
                onSelect={() => {
                  setEmbedMounted(true)
                  setDialog('embed')
                }}
              >
                <Code className="size-4" />
                Embed post
              </DropdownMenuItem>
            ) : null}
            {showOpenOriginal ? (
              <DropdownMenuItem asChild>
                <a href={statusUrl} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="size-4" />
                  Open original
                </a>
              </DropdownMenuItem>
            ) : null}

            <DropdownMenuSeparator />
            {isOwner || isOwnBlueskyPost ? (
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => setDialog('delete')}
              >
                <Trash2 className="size-4" />
                Delete post
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => {
                  setReportMounted(true)
                  setDialog('report')
                }}
              >
                <TriangleAlert className="size-4" />
                Report post
              </DropdownMenuItem>
            )}
          </PostSection>
        </DropdownMenuContent>
      </DropdownMenu>

      <MuteDialog
        open={dialog === 'mute'}
        onOpenChange={(open) => setDialog(open ? 'mute' : null)}
        actorName={actorName}
        targetActorId={targetActorId}
        onMuted={setRelationship}
        viewerActorId={viewerId}
        targetHandle={blueskyHandle}
      />
      <BlockDialog
        open={dialog === 'block'}
        onOpenChange={(open) => setDialog(open ? 'block' : null)}
        actorName={actorName}
        targetActorId={targetActorId}
        onBlocked={setRelationship}
        viewerActorId={viewerId}
        targetHandle={blueskyHandle}
      />
      {reportMounted ? (
        // A chunk that fails to load (deploy skew) shows under the ⋯ button,
        // like an action error, instead of replacing the page.
        <LazyChunkBoundary
          data-row-overlay
          className="absolute right-0 top-full z-10 mt-1 w-72 max-w-[calc(100vw-2rem)] bg-background"
        >
          <ReportDialog
            open={dialog === 'report'}
            onOpenChange={(open) => setDialog(open ? 'report' : null)}
            targetActorId={targetActorId}
            statusId={status.id}
            forwardDomain={reportForwardDomain}
            viewerActorId={viewerId}
          />
        </LazyChunkBoundary>
      ) : null}
      {embedMounted ? (
        <LazyChunkBoundary
          data-row-overlay
          className="absolute right-0 top-full z-10 mt-1 w-72 max-w-[calc(100vw-2rem)] bg-background"
        >
          <EmbedPostDialog
            open={dialog === 'embed'}
            onOpenChange={(open) => setDialog(open ? 'embed' : null)}
            status={status}
          />
        </LazyChunkBoundary>
      ) : null}
      <NewBookmarkFolderDialog
        actorId={viewerId}
        open={dialog === 'new-bookmark-folder'}
        onOpenChange={(open) => setDialog(open ? 'new-bookmark-folder' : null)}
        onCreated={(folder) =>
          handleBookmarkFolderChange(folder.id, { reportError: false })
        }
      />
      <DeleteDialog
        open={dialog === 'delete'}
        onOpenChange={(open) => setDialog(open ? 'delete' : null)}
        status={status}
        onPostDeleted={onPostDeleted}
      />
    </div>
  )
}
