'use client'

import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Eye,
  GripVertical,
  MoreHorizontal
} from 'lucide-react'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { type MouseEvent, useEffect, useMemo, useRef, useState } from 'react'

import {
  ActorInfo,
  ActorSwitcher
} from '@/lib/components/actor-switcher/ActorSwitcher'
import { useDrafts } from '@/lib/components/drafts/DraftsProvider'
import { Logo } from '@/lib/components/layout/logo'
import { type NavItem, buildNavLayout } from '@/lib/components/layout/nav-items'
import { useNavPreferences } from '@/lib/components/layout/nav-preferences-context'
import { useUnreadCount } from '@/lib/components/layout/unread-count-context'
import {
  createPreloadable,
  runWhenIdle
} from '@/lib/components/lazy/createPreloadable'
import { NewPostButton } from '@/lib/components/new-post/NewPostButton'
import { NotificationBadge } from '@/lib/components/notification-badge/NotificationBadge'
import { LazyChunkBoundary } from '@/lib/components/posts/lazy-chunk-boundary'
import { scrollPageToTop } from '@/lib/components/scroll-to-top-button/scrollPageToTop'
import { Badge } from '@/lib/components/ui/badge'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/lib/components/ui/dropdown-menu'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger
} from '@/lib/components/ui/tooltip'
import {
  type NavFeatureFlags,
  type NavItemId
} from '@/lib/services/navigation/navPreferences'
import { cn } from '@/lib/utils'

interface User {
  name: string
  username: string
  handle: string
  avatarUrl?: string
}

export interface UserList {
  id: string
  title: string
}

// The profile's own pages: the profile itself (its tabs are a `?tab=` query)
// and its follower lists. A post, an album or the fitness pages under the
// same `/@user` prefix are not the profile, so Profile is not current there.
const PROFILE_SUBPAGES: ReadonlySet<string> = new Set([
  'followers',
  'following'
])

// Usernames match case-insensitively, as the profile lookup does; the domain
// stays exact. `exact` rejects sub-paths such as `/followers`.
const isOwnProfilePath = (
  pathname: string,
  actor: { username: string; domain: string },
  exact: boolean
) => {
  const [first, ...rest] = pathname.split('/').slice(1)
  const subpath = rest.filter(Boolean)
  if (!first.startsWith('@')) return false
  if (exact ? subpath.length > 0 : subpath.length > 1) return false
  if (subpath.length === 1 && !PROFILE_SUBPAGES.has(subpath[0])) return false
  const [username, domain, ...extra] = first.slice(1).split('@')
  return (
    extra.length === 0 &&
    username.toLowerCase() === actor.username.toLowerCase() &&
    (domain === undefined || domain === actor.domain)
  )
}

export interface SidebarProps {
  variant?: 'responsive' | 'drawer'
  onNavigate?: () => void
  /**
   * Called instead of `onNavigate` when a tap stays on the page already open,
   * so the drawer closes and hands focus back to its menu button. It runs
   * `afterClose` (the scroll back to the top) once the drawer has released
   * the page's scroll lock.
   */
  onStay?: (afterClose: () => void) => void
  user?: User | null
  currentActor?: ActorInfo | null
  actors?: ActorInfo[]
  unreadCount?: number
  /**
   * Unresolved reports, shown on the Admin item for admins as the unread count
   * is on Notifications (capped by the caller; the badge shows 99+).
   */
  openReportCount?: number
  fitnessUrl?: string
  galleryUrl?: string
  isAdmin?: boolean
  lists?: UserList[]
  features?: Partial<NavFeatureFlags>
  /** The visited domain's own name, beside the logo (see `Logo`). */
  domainName?: string | null
  isLoading?: boolean
}

// A pointer that cannot hover never fires the reveal below, which would leave
// these controls invisible but still tappable — a blank gap that silently does
// something when touched. The collapsed rail lives at tablet widths, so that is
// not a hypothetical device.
const touchAlwaysVisibleClassName = '[@media(hover:none)]:opacity-100'

// The hover affordance shared by every customization control in the sidebar:
// invisible until the row is hovered or the control takes focus, and pinned
// visible while its own menu is open so the anchor doesn't fade underneath it.
const hoverControlClassName = cn(
  'opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100',
  touchAlwaysVisibleClassName
)

// What a grip opens, and the drag it starts, are code only someone rearranging
// their navigation needs, so they are one chunk that stays out of every page's
// first load (see the route JS budgets). It loads once the sidebar is idle, or
// at the first press of a grip if that comes sooner.
const loadNavRowMenu = () => import('@/lib/components/layout/nav-row-menu')
const loadNavRowMenuContent = () =>
  loadNavRowMenu().then((mod) => mod.NavRowMenuContent)
const DynamicNavRowMenuContent = dynamic(loadNavRowMenuContent, { ssr: false })
const { Component: NavRowMenuContent, preload: preloadNavRowMenuContent } =
  createPreloadable(loadNavRowMenuContent, DynamicNavRowMenuContent)

type StartDragReorder = Awaited<
  ReturnType<typeof loadNavRowMenu>
>['startDragReorder']
// Null until the chunk is here. A press before that cannot become a drag; it
// still opens the menu.
let startDragReorder: StartDragReorder | null = null
const preloadNavRowMenu = () => {
  void preloadNavRowMenuContent()
  void loadNavRowMenu()
    .then((mod) => {
      startDragReorder = mod.startDragReorder
    })
    // Opening the menu is what reports a chunk that cannot load.
    .catch(() => undefined)
}

interface NavRowMenuProps {
  item: NavItem
  canMoveUp: boolean
  canMoveDown: boolean
  onMoveUp: () => void
  onMoveDown: () => void
  onHide: () => void
  // The grip is what the row is dragged by: called once, on the drop.
  onReorder: (dragId: NavItemId, overId: NavItemId) => void
  onNavigate?: () => void
  // The Lists row lays its controls out in flow next to the collapse chevron;
  // every other row has no such neighbour and pins the grip to the right.
  inline?: boolean
  isDrawer?: boolean
}

const NavRowMenu = ({
  onReorder,
  inline = false,
  isDrawer = false,
  ...content
}: NavRowMenuProps) => {
  const [isOpen, setOpen] = useState(false)
  // The contents mount on the first open and stay, so the menu animates out.
  const [isMounted, setMounted] = useState(false)
  const setMenuOpen = (open: boolean) => {
    if (open) setMounted(true)
    setOpen(open)
  }

  return (
    <DropdownMenu open={isOpen} onOpenChange={setMenuOpen}>
      <DropdownMenuTrigger
        asChild
        // Radix opens the menu on pointer down, which leaves no way to tell a
        // press that becomes a drag from one that asks for the menu. The grip
        // gives the press to the drag and opens the menu on the click, which
        // no longer comes once the row has moved.
        onPointerDown={(event) => {
          event.preventDefault()
          preloadNavRowMenu()
          startDragReorder?.(event, onReorder)
        }}
        onClick={() => setMenuOpen(true)}
      >
        <button
          type="button"
          // A finger here moves the row, not the list (app/globals.css).
          data-drag-handle=""
          aria-label={`${content.item.label} sidebar options`}
          className={cn(
            'grid shrink-0 select-none place-items-center rounded-none text-muted-foreground hover:bg-muted hover:text-foreground',
            isDrawer
              ? 'h-11 w-11 opacity-100'
              : cn(
                  'h-7 w-7',
                  hoverControlClassName,
                  // The row stops at the list's edge, so hover alone would
                  // let the grip fade under a pointer that went further.
                  'data-[drag=lifted]:opacity-100'
                ),
            !inline &&
              (isDrawer
                ? 'absolute right-1 top-1/2 -translate-y-1/2'
                : 'absolute right-1.5 top-1/2 -translate-y-1/2')
          )}
        >
          <GripVertical className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      {isMounted ? (
        // A chunk that cannot load (a deploy under an open tab, or offline)
        // says so under the row instead of replacing the page with its error.
        <LazyChunkBoundary className="absolute right-0 top-full z-50 mt-1 w-56 bg-background">
          <NavRowMenuContent {...content} />
        </LazyChunkBoundary>
      ) : null}
    </DropdownMenu>
  )
}

// The gray 18 px count pill on the Drafts row. Decorative: the count is read
// out by the sr-only text beside it (row) or the link's label (rail).
function DraftsBadge({
  count,
  className
}: {
  count: number
  className?: string
}) {
  return (
    <Badge
      tone="gray"
      aria-hidden="true"
      className={cn(
        'h-[18px] min-w-[18px] justify-center px-1 py-0 font-mono tabular-nums',
        className
      )}
    >
      {count > 99 ? '99+' : count}
    </Badge>
  )
}

export function Sidebar({
  variant = 'responsive',
  onNavigate,
  onStay,
  user,
  currentActor,
  actors = [],
  unreadCount: renderedUnreadCount = 0,
  openReportCount = 0,
  fitnessUrl,
  galleryUrl,
  isAdmin = false,
  lists = [],
  features,
  domainName,
  isLoading = false
}: SidebarProps) {
  const isDrawer = variant === 'drawer'
  const pathname = usePathname()
  const unreadCount = useUnreadCount(renderedUnreadCount)
  const drafts = useDrafts()
  const unsentCount = drafts?.count ?? 0
  const heldPostCount = drafts?.heldPostCount ?? 0
  // The Drafts page lists both.
  const draftsCount = unsentCount + heldPostCount
  const draftsCountLabel = [
    unsentCount > 0 ? `${unsentCount} unsent` : null,
    heldPostCount > 0 ? `${heldPostCount} being checked` : null
  ]
    .filter(Boolean)
    .join(', ')
  const { order, hidden, hideItem, showItem, move, moveTo, commit } =
    useNavPreferences()
  const profileUrl = currentActor
    ? `/@${currentActor.username}@${currentActor.domain}`
    : user
      ? `/${user.handle}`
      : undefined
  const { shown, more } = useMemo(
    () =>
      buildNavLayout({
        profileUrl,
        fitnessUrl,
        galleryUrl,
        isAdmin,
        features,
        prefs: { navOrder: order, navHidden: hidden }
      }),
    [features, fitnessUrl, galleryUrl, hidden, isAdmin, order, profileUrl]
  )
  // Reordering moves a row among the ones that are actually on screen, so
  // hidden and unavailable items keep their slot.
  const visibleIds = useMemo(
    () => new Set<NavItemId>(shown.map((item) => item.id)),
    [shown]
  )
  const reorderRow = (dragId: NavItemId, overId: NavItemId) => {
    moveTo(dragId, overId, visibleIds)
    commit()
  }
  useEffect(() => runWhenIdle(preloadNavRowMenu), [])

  // The proxy rewrites a bare `/@user` to `/@user@host` without changing the
  // browser URL, so the Profile href (the long form) never equals the
  // pathname on the short form. Both forms are the same page. This assumes the
  // request host is the current actor's domain; on a multi-domain server the
  // short form on another host is a different actor.
  const matchesRoute = (href: string, exact: boolean) => {
    if (href === '/') {
      return pathname === '/' || pathname === '/app'
    }
    if (currentActor && href === profileUrl) {
      return isOwnProfilePath(pathname, currentActor, exact)
    }
    return pathname === href || (!exact && pathname.startsWith(href + '/'))
  }

  const isItemActive = (href: string) => matchesRoute(href, false)

  // Tapping the item of the page already open goes back to its top, as
  // tapping a column header does in Mastodon, instead of re-opening the same
  // route at the same scroll position. A page with a query (a search, a
  // filter) still resets to its plain form, and modified clicks keep their
  // link behaviour (new tab, new window).
  const handleNavClick =
    (href: string) => (event: MouseEvent<HTMLAnchorElement>) => {
      const isCurrentPage =
        matchesRoute(href, true) && window.location.search === ''
      if (
        isCurrentPage &&
        !event.defaultPrevented &&
        event.button === 0 &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.shiftKey &&
        !event.altKey
      ) {
        event.preventDefault()
        if (onStay) onStay(scrollPageToTop)
        else scrollPageToTop()
        return
      }
      onNavigate?.()
    }

  const isListsSectionActive =
    pathname === '/feeds' || pathname.startsWith('/feeds/')
  // Default the Lists group open whenever the user is inside it so the active
  // list is visible without an extra click; otherwise start collapsed.
  const [isListsOpen, setListsOpen] = useState(isListsSectionActive)

  // Client-side navigation keeps the sidebar mounted, so the initial state
  // above doesn't re-run. Re-open the group whenever the route enters the Lists
  // section (the user can still collapse it manually afterwards).
  useEffect(() => {
    if (isListsSectionActive) setListsOpen(true)
  }, [isListsSectionActive])

  const isMoreSectionActive = more.some((item) => isItemActive(item.href))
  const [isMoreOpen, setMoreOpen] = useState(isMoreSectionActive)
  useEffect(() => {
    if (isMoreSectionActive) setMoreOpen(true)
  }, [isMoreSectionActive])

  // The count an item carries wherever it is listed, hidden under More too:
  // unsent drafts and posts being checked on Drafts, unresolved reports on
  // Admin, unread on Notifications (which is pinned, so never under More).
  const itemCountLabel = (id: NavItemId): string | null => {
    if (id === 'drafts' && draftsCount > 0) return draftsCountLabel
    if (id === 'admin' && openReportCount > 0) {
      return `${openReportCount} ${openReportCount === 1 ? 'unresolved report' : 'unresolved reports'}`
    }
    if (id === 'notifications' && unreadCount > 0) {
      return `${unreadCount} unread`
    }
    return null
  }
  // A More row's count: the badge, with the words beside it for a reader.
  const renderMoreRowCount = (id: NavItemId) => {
    const label = itemCountLabel(id)
    if (!label) return null
    return (
      <>
        {id === 'drafts' ? (
          <DraftsBadge count={draftsCount} className="ml-auto" />
        ) : (
          <NotificationBadge
            count={id === 'admin' ? openReportCount : unreadCount}
            aria-hidden="true"
            className="static ml-auto"
          />
        )}
        <span className="sr-only"> ({label})</span>
      </>
    )
  }

  // The rail is a column of icons that scrolls on a short tablet screen, so
  // the current page's item can sit below its fold. Bring it into view when
  // the rail mounts and whenever the route changes. `nearest` leaves an item
  // already on screen where it is. The rail is not displayed outside tablet
  // widths, where this does nothing.
  const railNavRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const current = railNavRef.current?.querySelector<HTMLElement>(
      '[aria-current="page"]'
    )
    current?.scrollIntoView?.({ block: 'nearest' })
  }, [pathname])

  // Hiding a row and putting it back both unmount the control that did it: the
  // row moves between the navigation and the More group, taking its menu or
  // the eye with it. A browser hands focus to the document body when a focused
  // element goes away, so without this a keyboard user tidying their sidebar
  // starts again from the top of the document after every item. Focus follows
  // the row to where the menu said it was going.
  const rowRefs = useRef(new Map<string, HTMLElement | null>())
  const registerRow = (key: string) => (node: HTMLElement | null) => {
    rowRefs.current.set(key, node)
  }
  // Candidate keys, best first: the More group is collapsed unless the user
  // opened it, so a row hidden into it is usually represented by its toggle.
  const focusAfterChangeRef = useRef<string[] | null>(null)
  useEffect(() => {
    const candidates = focusAfterChangeRef.current
    if (!candidates) return
    focusAfterChangeRef.current = null
    for (const key of candidates) {
      const node = rowRefs.current.get(key)
      if (node) {
        node.focus()
        return
      }
    }
  }, [shown, more])

  const hideRow = (id: NavItemId) => {
    focusAfterChangeRef.current = [`more:${id}`, 'more:toggle']
    hideItem(id)
  }

  const restoreRow = (id: NavItemId) => {
    focusAfterChangeRef.current = [`nav:${id}`]
    showItem(id)
  }

  const renderRowMenu = (item: NavItem, index: number, inline = false) => (
    <NavRowMenu
      item={item}
      inline={inline}
      isDrawer={isDrawer}
      canMoveUp={index > 0}
      canMoveDown={index < shown.length - 1}
      onMoveUp={() => move(item.id, -1, visibleIds)}
      onMoveDown={() => move(item.id, 1, visibleIds)}
      onHide={() => hideRow(item.id)}
      onReorder={reorderRow}
      onNavigate={onNavigate}
    />
  )

  // The fixed sidebar clears the home indicator itself; inside the drawer the
  // panel already pads by the inset, so adding it here would double it.
  const accountRowClassName = cn(
    'border-t px-4 pt-4',
    isDrawer ? 'pb-4' : 'pb-[calc(env(safe-area-inset-bottom,0px)+1rem)]'
  )

  return (
    <TooltipProvider delayDuration={0}>
      {/* Full sidebar - Desktop / Drawer. h-dvh, not h-screen: iOS Safari's
          100vh is the height with its toolbars hidden, so while they show, the
          bottom of a 100vh rail (the account) sits behind them. The fixed
          rail grows by the left safe area (the notch in landscape) instead of
          sliding under it, padding its content clear, and the body's matching
          padding moves the page over by the same. */}
      <aside
        className={cn(
          isDrawer
            ? 'flex h-full w-full min-h-0 flex-col bg-background'
            : 'fixed left-0 top-0 z-40 h-dvh w-[calc(280px+env(safe-area-inset-left,0px))] border-r bg-surface-chrome safe-area-pl backdrop-blur hidden xl:flex flex-col'
        )}
      >
        {/* flex, not block: the Logo link is inline-flex, and as an inline
            box in a block wrapper it sits in a 38px line box instead of its own
            32px, pushing the whole nav 6px down. */}
        {/* New post sits at the right of the logo row as a small keycap, so
            it does not compete with Timeline's composer. The row is 40px
            tall with it (py-5 keeps the logo where p-6 put it); the phone
            drawer leaves it out: phones have the floating button instead. */}
        <div
          className={cn(
            'flex items-center justify-between gap-3',
            isDrawer ? 'p-6 pr-14' : 'px-6 py-5'
          )}
        >
          <Logo size="md" name={domainName} onNavigate={onNavigate} />
          {!isDrawer && <NewPostButton variant="sidebar" />}
        </div>

        {/* min-h-0 + overflow lets the nav scroll when a long Lists group (or
            many nav items) would otherwise push the account switcher footer
            below the fixed, full-height sidebar. */}
        <nav className="min-h-0 flex-1 overflow-y-auto px-3 pt-1">
          <ul className="space-y-1">
            {shown.map((item, index) => {
              const isActive = isItemActive(item.href)
              const isNotifications = item.id === 'notifications'
              const isAdminItem = item.id === 'admin'

              // The Lists entry expands into the user's lists when they have
              // any; otherwise it stays a plain link to the (empty) index.
              if (item.id === 'lists' && lists.length > 0) {
                const isListsActive =
                  isListsSectionActive &&
                  !lists.some((list) => pathname === `/feeds/${list.id}`)
                return (
                  <li key={item.id} data-drag-id={item.id} className="relative">
                    <div
                      className={cn(
                        'group flex items-center rounded-none text-sm font-medium transition-colors',
                        isListsSectionActive
                          ? 'text-primary-text'
                          : 'text-muted-foreground',
                        // The wash spans the whole row, under the row menu
                        // and chevron too, like every other current row.
                        isListsActive &&
                          'bg-surface-accent shadow-[inset_2px_0_0_var(--primary)]'
                      )}
                    >
                      <Link
                        href={item.href}
                        onClick={onNavigate}
                        // Exactly one link in a navigation may claim the current
                        // page: inside one of the lists below, that link is the
                        // claimant; anywhere else in the section — the index,
                        // the new-list form, a list's edit page — this row is.
                        aria-current={isListsActive ? 'page' : undefined}
                        className={cn(
                          'flex flex-1 items-center gap-3 rounded-none px-3 py-2 transition-colors',
                          isDrawer && 'min-h-[44px]',
                          !isListsSectionActive &&
                            'hover:bg-muted hover:text-foreground'
                        )}
                      >
                        <item.icon
                          className={cn(
                            'h-5 w-5',
                            isListsSectionActive && 'text-primary'
                          )}
                        />
                        {item.label}
                      </Link>
                      {renderRowMenu(item, index, true)}
                      <button
                        type="button"
                        aria-label={
                          isListsOpen
                            ? 'Collapse custom feeds'
                            : 'Expand custom feeds'
                        }
                        aria-expanded={isListsOpen}
                        onClick={() => setListsOpen((open) => !open)}
                        className={cn(
                          'mr-1 rounded-none p-1 hover:bg-muted hover:text-foreground',
                          isDrawer &&
                            'min-h-[44px] min-w-[44px] flex items-center justify-center'
                        )}
                      >
                        {isListsOpen ? (
                          <ChevronDown
                            className={cn(
                              'h-4 w-4',
                              isListsSectionActive && 'text-primary'
                            )}
                          />
                        ) : (
                          <ChevronRight
                            className={cn(
                              'h-4 w-4',
                              isListsSectionActive && 'text-primary'
                            )}
                          />
                        )}
                      </button>
                    </div>
                    {isListsOpen && (
                      <ul className="mt-1 space-y-1 pl-7">
                        {lists.map((list) => {
                          const isListActive = pathname === `/feeds/${list.id}`
                          return (
                            <li key={list.id}>
                              <Link
                                href={`/feeds/${list.id}`}
                                onClick={onNavigate}
                                aria-current={isListActive ? 'page' : undefined}
                                className={cn(
                                  'block truncate rounded-none px-3 py-2 text-sm font-medium transition-colors',
                                  isDrawer && 'min-h-[44px] flex items-center',
                                  isListActive
                                    ? 'bg-surface-accent text-primary-text shadow-[inset_2px_0_0_var(--primary)]'
                                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                                )}
                              >
                                {list.title}
                              </Link>
                            </li>
                          )
                        })}
                      </ul>
                    )}
                  </li>
                )
              }

              return (
                <li
                  key={item.id}
                  data-drag-id={item.id}
                  className="group relative"
                >
                  <Link
                    href={item.href}
                    onClick={handleNavClick(item.href)}
                    ref={registerRow(`nav:${item.id}`)}
                    aria-current={isActive ? 'page' : undefined}
                    prefetch={item.id === 'profile' ? false : undefined}
                    className={cn(
                      'flex items-center gap-3 rounded-none px-3 py-2 text-sm font-medium transition-colors relative',
                      isDrawer ? 'min-h-[44px] pr-14' : 'pr-10',
                      isActive
                        ? 'bg-surface-accent text-primary-text shadow-[inset_2px_0_0_var(--primary)]'
                        : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                    )}
                  >
                    <item.icon
                      className={cn('h-5 w-5', isActive && 'text-primary')}
                    />
                    {item.label}
                    {item.id === 'drafts' && draftsCount > 0 && (
                      <>
                        <DraftsBadge count={draftsCount} className="ml-auto" />
                        <span className="sr-only"> ({draftsCountLabel})</span>
                      </>
                    )}
                    {isNotifications && unreadCount > 0 && (
                      <>
                        <NotificationBadge
                          count={unreadCount}
                          aria-hidden="true"
                          // The badge and the grip share the right edge, so it
                          // steps aside while the row is hovered on desktop;
                          // in drawer mode it stays visible.
                          className={cn(
                            'static ml-1',
                            isDrawer
                              ? ''
                              : 'transition-opacity group-hover:opacity-0'
                          )}
                        />
                        <span className="sr-only"> ({unreadCount} unread)</span>
                      </>
                    )}
                    {isAdminItem && openReportCount > 0 && (
                      <>
                        <NotificationBadge
                          count={openReportCount}
                          aria-hidden="true"
                          // Same as the Notifications badge: it steps aside
                          // while the row is hovered on desktop.
                          className={cn(
                            'static ml-1',
                            isDrawer
                              ? ''
                              : 'transition-opacity group-hover:opacity-0'
                          )}
                        />
                        <span className="sr-only">
                          {' '}
                          ({openReportCount}{' '}
                          {openReportCount === 1
                            ? 'unresolved report'
                            : 'unresolved reports'}
                          )
                        </span>
                      </>
                    )}
                  </Link>
                  {renderRowMenu(item, index)}
                </li>
              )
            })}

            {/* Items the user hid stay one click away rather than gone. The
                group is absent entirely when nothing is hidden, so an
                uncustomized sidebar looks exactly like it always has. */}
            {more.length > 0 && (
              <li className="pt-1">
                <button
                  type="button"
                  ref={registerRow('more:toggle')}
                  onClick={() => setMoreOpen((open) => !open)}
                  aria-expanded={isMoreOpen}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-none px-3 py-2 text-sm font-medium transition-colors hover:bg-muted hover:text-foreground',
                    isDrawer && 'min-h-[44px]',
                    isMoreSectionActive && !isMoreOpen
                      ? 'text-primary-text'
                      : 'text-muted-foreground'
                  )}
                >
                  <MoreHorizontal
                    className={cn(
                      'h-5 w-5',
                      isMoreSectionActive && !isMoreOpen && 'text-primary'
                    )}
                  />
                  More
                  <span className="ml-auto inline-flex items-center gap-1.5 text-xs">
                    {more.length}
                    {isMoreOpen ? (
                      <ChevronUp
                        className={cn(
                          'h-4 w-4',
                          isMoreSectionActive && 'text-primary'
                        )}
                      />
                    ) : (
                      <ChevronDown
                        className={cn(
                          'h-4 w-4',
                          isMoreSectionActive && 'text-primary'
                        )}
                      />
                    )}
                  </span>
                </button>
                {isMoreOpen && (
                  <ul className="mt-1 space-y-1">
                    {more.map((item) => {
                      const isActive = isItemActive(item.href)
                      return (
                        <li key={item.id} className="group relative">
                          <Link
                            href={item.href}
                            onClick={handleNavClick(item.href)}
                            ref={registerRow(`more:${item.id}`)}
                            aria-current={isActive ? 'page' : undefined}
                            prefetch={item.id === 'profile' ? false : undefined}
                            className={cn(
                              'flex items-center gap-3 rounded-none py-1.5 pl-6 text-sm transition-colors',
                              isDrawer ? 'min-h-[44px] pr-14' : 'pr-10',
                              isActive
                                ? 'bg-surface-accent text-primary-text shadow-[inset_2px_0_0_var(--primary)]'
                                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                            )}
                          >
                            <item.icon
                              className={cn(
                                'h-[18px] w-[18px]',
                                isActive && 'text-primary'
                              )}
                            />
                            {item.label}
                            {renderMoreRowCount(item.id)}
                          </Link>
                          <button
                            type="button"
                            aria-label={`Show ${item.label} in sidebar`}
                            onClick={() => restoreRow(item.id)}
                            className={cn(
                              'absolute right-1.5 top-1/2 grid -translate-y-1/2 place-items-center rounded-none text-muted-foreground hover:bg-muted hover:text-foreground',
                              isDrawer
                                ? 'h-11 w-11 opacity-100'
                                : cn('h-7 w-7', hoverControlClassName)
                            )}
                          >
                            <Eye className="h-4 w-4" />
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </li>
            )}
          </ul>
        </nav>

        {currentActor || user ? (
          <div className={accountRowClassName}>
            <ActorSwitcher
              currentActor={currentActor}
              actors={actors}
              user={user}
              onNavigate={onNavigate}
              variant="row"
              drawer={isDrawer}
            />
          </div>
        ) : isLoading ? (
          <div className={accountRowClassName} aria-hidden="true">
            <div
              className={cn(
                'flex items-center gap-3 rounded-none p-2',
                isDrawer && 'min-h-[44px]'
              )}
            >
              <div className="skeleton h-10 w-10 shrink-0 rounded-full" />
              <div className="flex-1 space-y-1.5 overflow-hidden">
                <div className="skeleton h-4 w-24 rounded-sm" />
                <div className="skeleton h-3 w-32 rounded-sm" />
              </div>
            </div>
          </div>
        ) : null}
      </aside>

      {/* Collapsed sidebar - Tablet. Same h-dvh and safe-area reasons as the
          full sidebar. */}
      {variant === 'responsive' && (
        <aside className="fixed left-0 top-0 z-40 h-dvh w-[calc(72px+env(safe-area-inset-left,0px))] border-r bg-surface-chrome safe-area-pl backdrop-blur hidden md:flex xl:hidden flex-col items-center">
          {/* flex for the same reason as the full sidebar's logo wrapper. The
              rail draws the logo at y 20 and its first item at y 64, so the
              extra 4px on top comes off the bottom (20 + 32 + 12 = 64). */}
          <div className="flex px-4 pt-5 pb-3">
            <Logo showText={false} size="md" name={domainName} />
          </div>
          <NewPostButton variant="rail" />

          <nav ref={railNavRef} className="min-h-0 flex-1 overflow-y-auto pb-4">
            <ul className="space-y-2">
              {shown.map((item) => {
                const isActive = isItemActive(item.href)
                const isNotifications = item.id === 'notifications'
                const isAdminItem = item.id === 'admin'
                return (
                  <li key={item.id}>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Link
                          href={item.href}
                          onClick={handleNavClick(item.href)}
                          ref={registerRow(`rail:${item.id}`)}
                          prefetch={item.id === 'profile' ? false : undefined}
                          // The row is an icon, and the tooltip beside it only
                          // describes: without this the rail reads out as a list
                          // of unnamed links — including to whoever has just been
                          // handed one by restoring an item.
                          aria-label={
                            itemCountLabel(item.id)
                              ? `${item.label} (${itemCountLabel(item.id)})`
                              : item.label
                          }
                          aria-current={isActive ? 'page' : undefined}
                          className={cn(
                            'flex items-center justify-center rounded-none p-3 transition-colors relative',
                            isActive
                              ? 'bg-surface-accent text-primary shadow-[inset_2px_0_0_var(--primary)]'
                              : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                          )}
                        >
                          <item.icon className="h-6 w-6" />
                          {item.id === 'drafts' && draftsCount > 0 && (
                            <DraftsBadge
                              count={draftsCount}
                              // Over the rail icon the default pale gray fill is
                              // ~1.1:1 on the light rail (and #383838 is dim on
                              // the dark one): a solid muted-foreground fill with
                              // background-coloured text, in both themes, reads as
                              // the sibling of the notification badge.
                              className="absolute -top-1 -right-1 bg-muted-foreground text-background dark:bg-muted-foreground dark:text-background"
                            />
                          )}
                          {isNotifications && unreadCount > 0 && (
                            <NotificationBadge
                              count={unreadCount}
                              className="absolute -top-1 -right-1"
                            />
                          )}
                          {isAdminItem && openReportCount > 0 && (
                            <NotificationBadge
                              count={openReportCount}
                              className="absolute -top-1 -right-1"
                            />
                          )}
                        </Link>
                      </TooltipTrigger>
                      <TooltipContent side="right">{item.label}</TooltipContent>
                    </Tooltip>
                  </li>
                )
              })}

              {more.length > 0 && (
                <li>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        aria-label="More navigation"
                        className={cn(
                          'flex w-full items-center justify-center rounded-none p-3 transition-colors',
                          isMoreSectionActive
                            ? 'bg-surface-accent text-primary shadow-[inset_2px_0_0_var(--primary)]'
                            : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                        )}
                      >
                        <MoreHorizontal className="h-6 w-6" />
                      </button>
                    </DropdownMenuTrigger>
                    {/* Every row is a pair of real menu items — open it, or put
                        it back. Radix swallows Tab inside its menu and only moves
                        focus between registered items, so anything else here (a
                        plain link, a button inside a row) is unreachable from the
                        keyboard. The restore item is an icon laid over the
                        row's right end, hidden until the row is hovered or
                        focused, exactly like the sidebar's, so each row is as
                        tall as any other menu row. */}
                    <DropdownMenuContent
                      side="right"
                      align="start"
                      className="w-56"
                    >
                      {more.map((item) => {
                        const isActive = isItemActive(item.href)
                        return (
                          <div key={item.id} className="group relative">
                            <DropdownMenuItem asChild>
                              <Link
                                href={item.href}
                                aria-current={isActive ? 'page' : undefined}
                                prefetch={
                                  item.id === 'profile' ? false : undefined
                                }
                                className={cn(
                                  'flex items-center gap-2.5 pr-10',
                                  isActive && 'text-primary-text'
                                )}
                              >
                                <item.icon
                                  className={cn(
                                    'h-4 w-4 shrink-0',
                                    isActive && 'text-primary'
                                  )}
                                />
                                {item.label}
                                {renderMoreRowCount(item.id)}
                              </Link>
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              // Named per row: arrowing through the flyout
                              // otherwise announces the same bare command once
                              // per hidden item, with nothing tying it to a row.
                              aria-label={`Show ${item.label} in sidebar`}
                              onSelect={(event) => {
                                // Keep the flyout open so several items can be
                                // restored in one visit.
                                event.preventDefault()
                                // Radix moves focus to the next row for all but
                                // the last item, whose restore takes the flyout
                                // and this trigger with it — so that one hands
                                // focus to the rail button the item just became.
                                if (more.length === 1) {
                                  focusAfterChangeRef.current = [
                                    `rail:${item.id}`
                                  ]
                                }
                                showItem(item.id)
                              }}
                              className={cn(
                                'absolute right-1 top-1/2 h-7 w-7 -translate-y-1/2 justify-center rounded-none p-0',
                                // On touch the eye takes the row's whole height
                                // and the link's right padding, so a near miss
                                // restores instead of navigating away.
                                'pointer-coarse:right-0 pointer-coarse:h-8 pointer-coarse:w-10',
                                // Radix marks the keyboard-focused item with
                                // data-highlighted rather than :focus-visible, so
                                // arrowing onto the row or the eye reveals it.
                                'opacity-0 transition-opacity group-hover:opacity-100 group-has-[[data-highlighted]]:opacity-100',
                                touchAlwaysVisibleClassName
                              )}
                            >
                              <Eye className="h-4 w-4" />
                            </DropdownMenuItem>
                          </div>
                        )
                      })}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </li>
              )}
            </ul>
          </nav>

          {currentActor || user ? (
            <div className="flex w-full justify-center border-t px-3 pt-3 pb-[calc(env(safe-area-inset-bottom,0px)+0.75rem)]">
              <ActorSwitcher
                currentActor={currentActor}
                actors={actors}
                user={user}
                onNavigate={onNavigate}
                variant="rail"
              />
            </div>
          ) : isLoading ? (
            <div
              aria-hidden="true"
              className="flex w-full justify-center border-t px-3 pt-3 pb-[calc(env(safe-area-inset-bottom,0px)+0.75rem)]"
            >
              <div className="skeleton h-10 w-10 rounded-full" />
            </div>
          ) : null}
        </aside>
      )}
    </TooltipProvider>
  )
}
