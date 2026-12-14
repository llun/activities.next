'use client'

import {
  ChevronDown,
  ChevronUp,
  GripVertical,
  History,
  Lock
} from 'lucide-react'
import { FC, useEffect, useMemo, useState } from 'react'

import { startDragReorder } from '@/lib/components/drag-reorder/dragReorder'
import {
  type BuildNavItemsParams,
  availableNavIds,
  getNavItem
} from '@/lib/components/layout/nav-items'
import { useNavPreferences } from '@/lib/components/layout/nav-preferences-context'
import { PageHeader } from '@/lib/components/page-header'
import { Alert } from '@/lib/components/surface/Alert'
import {
  FRAMED_LIST_ITEM_CLASS,
  FramedList
} from '@/lib/components/surface/FramedList'
import { SavedIndicator } from '@/lib/components/surface/SaveBar'
import { Section } from '@/lib/components/surface/Section'
import { Button } from '@/lib/components/ui/button'
import { Switch } from '@/lib/components/ui/switch'
import {
  type NavFeatureFlags,
  type NavItemId
} from '@/lib/services/navigation/navPreferences'
import { cn } from '@/lib/utils'

export interface NavigationSettingsProps {
  fitnessUrl?: string
  galleryUrl?: string
  profileUrl?: string
  isAdmin?: boolean
  features?: Partial<NavFeatureFlags>
}

type Props = NavigationSettingsProps

const Chip: FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="whitespace-nowrap rounded-sm bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
    {children}
  </span>
)

const StatusCaption: FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
    <Lock className="h-3.5 w-3.5" />
    {children}
  </span>
)

export const NavigationSettings: FC<Props> = ({
  fitnessUrl,
  galleryUrl,
  profileUrl,
  isAdmin = false,
  features
}) => {
  const { order, hidden, hideItem, showItem, moveTo, commit, reset } =
    useNavPreferences()
  // A drop splices within this list, hidden rows included, as the arrows do.
  const reorderRow = (dragId: NavItemId, overId: NavItemId) => {
    moveTo(dragId, overId)
    commit()
  }
  // Carries a sequence number because the same sentence gets announced twice in
  // a row: a live region whose text is unchanged is not a DOM change, so
  // holding "Move down" against the bottom of the list would say "already last"
  // once and then go silent. The number keys the node, so every announcement
  // replaces it whether or not the words moved.
  const [announcement, setAnnouncement] = useState({ text: '', seq: 0 })
  const announce = (text: string) =>
    setAnnouncement((current) => ({ text, seq: current.seq + 1 }))
  // A feature the admin turned off still gets a row — greyed out, with the chip
  // that explains why it vanished from the sidebar. Items this account simply
  // does not have (Admin for a regular user) are a permission rather than a
  // preference, so they are left out entirely.
  const rows = useMemo(() => {
    const navParams: BuildNavItemsParams = {
      fitnessUrl,
      galleryUrl,
      profileUrl,
      isAdmin,
      features
    }
    const available = availableNavIds(navParams)
    const thisAccountsItems = availableNavIds({
      fitnessUrl,
      galleryUrl,
      profileUrl,
      isAdmin
    })
    return order
      .filter((id) => thisAccountsItems.has(id))
      .map((id) => ({
        item: getNavItem(id, navParams),
        isHidden: hidden.includes(id),
        isFeatureOff: !available.has(id)
      }))
  }, [features, fitnessUrl, galleryUrl, hidden, isAdmin, order, profileUrl])

  // Moves a row to the next position *in this list*, which is what dragging
  // does here. The sidebar's own moves skip over hidden items instead, because
  // there they are not on screen to move past. Here they are.
  const moveRow = (id: NavItemId, label: string, direction: -1 | 1) => {
    const position = rows.findIndex((row) => row.item.id === id)
    const target = rows[position + direction]
    // At either end nothing moves, and reporting a move that did not happen
    // misleads anyone who cannot see the row — so report the end of the list.
    if (!target) {
      announce(`${label} is already ${direction === -1 ? 'first' : 'last'}`)
      return
    }

    moveTo(id, target.item.id)
    commit()
    announce(
      `${label} moved ${direction === -1 ? 'up' : 'down'}, position ${
        position + direction + 1
      } of ${rows.length}`
    )
  }

  const handleKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    id: NavItemId,
    label: string
  ) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    moveRow(id, label, event.key === 'ArrowUp' ? -1 : 1)
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Sidebar"
        description="Choose what shows in your sidebar, and in what order. Hidden items stay one click away under More."
      />

      <Section
        title="Sidebar items"
        description="Drag or use the arrows to reorder. Pinned items always show; items your admin turned off are unavailable for everyone. Changes save as you make them."
        actions={
          <>
            <SaveStatus />
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                reset()
                announce('Sidebar reset to defaults')
              }}
            >
              <History className="h-4 w-4" />
              Reset to defaults
            </Button>
          </>
        }
      >
        <SaveFailure onRetrySaved={() => announce('Your changes are saved')} />
        <FramedList aria-label="Sidebar items">
          {rows.map(({ item, isHidden, isFeatureOff }, index) => (
            <li
              key={item.id}
              data-drag-id={item.id}
              // A mouse picks the row up anywhere that is not one of its
              // controls. A finger has to use the grip, so that a swipe
              // across the row still scrolls the page.
              onPointerDown={(event) => {
                if (isFeatureOff || event.pointerType !== 'mouse') return
                if ((event.target as Element).closest('button')) return
                startDragReorder(event, reorderRow)
              }}
              className={cn(
                'flex items-center gap-3 transition-colors',
                FRAMED_LIST_ITEM_CLASS,
                // select-none: dragging the row must not select its text.
                isFeatureOff ? 'opacity-55' : 'cursor-grab select-none'
              )}
            >
              <button
                type="button"
                // A finger here moves the row, not the page (app/globals.css).
                // Not on a row that cannot move: a swipe there still scrolls.
                data-drag-handle={isFeatureOff ? undefined : ''}
                aria-label={`Reorder ${item.label}: use arrow up and arrow down keys to move`}
                disabled={isFeatureOff}
                onPointerDown={
                  isFeatureOff
                    ? undefined
                    : (event) => startDragReorder(event, reorderRow)
                }
                onKeyDown={(event) => handleKeyDown(event, item.id, item.label)}
                // The pseudo-element makes the 16px glyph a target a finger
                // can hit, out to the row's edges.
                className="relative shrink-0 text-muted-foreground after:absolute after:-inset-y-5 after:-right-3 after:-left-4"
              >
                <GripVertical className="h-4 w-4" />
              </button>

              <span
                className={cn(
                  // Below 375px the row has no room for both this and the
                  // grip without cutting the item's name, so the tile goes:
                  // it takes more width than the grip, and the name says the
                  // same thing.
                  'grid h-8 w-8 shrink-0 place-items-center rounded-md bg-muted max-[374px]:hidden',
                  isHidden || isFeatureOff
                    ? 'text-muted-foreground'
                    : 'text-foreground'
                )}
              >
                <item.icon className="h-4 w-4" />
              </span>

              <div className="min-w-0 flex-1">
                <div
                  className={cn(
                    'flex items-center gap-2 text-sm font-medium',
                    isHidden && 'text-muted-foreground'
                  )}
                >
                  <span className="truncate">{item.label}</span>
                  {isHidden && !isFeatureOff && <Chip>under More</Chip>}
                  {isFeatureOff && <Chip>off for this server</Chip>}
                </div>
                {/* Wraps on a phone, where one line holds two or three
                    words; one truncated line from `sm`. */}
                <p className="text-xs text-muted-foreground sm:truncate">
                  {item.blurb}
                </p>
              </div>

              {/* The way to reorder without dragging: the same two moves
                  the sidebar's own row menu offers. */}
              {!isFeatureOff && (
                <div className="flex shrink-0 items-center gap-1">
                  {/* aria-disabled, not disabled: a browser blurs a focused
                      element the moment it is disabled, so pressing a row to
                      the end of the list would drop a keyboard user back to
                      the top of the document. Pressing it here says the row
                      is already there instead. */}
                  <button
                    type="button"
                    aria-label={`Move ${item.label} up`}
                    aria-disabled={index === 0}
                    onClick={() => moveRow(item.id, item.label, -1)}
                    className={cn(
                      'grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:size-10',
                      index === 0 && 'opacity-40 hover:bg-transparent'
                    )}
                  >
                    <ChevronUp className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Move ${item.label} down`}
                    aria-disabled={index === rows.length - 1}
                    onClick={() => moveRow(item.id, item.label, 1)}
                    className={cn(
                      'grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:size-10',
                      index === rows.length - 1 &&
                        'opacity-40 hover:bg-transparent'
                    )}
                  >
                    <ChevronDown className="h-4 w-4" />
                  </button>
                </div>
              )}

              {/* One fixed-width cell for the switch or the caption that
                  stands in for it, so the rows' controls line up. */}
              <div
                data-slot="sidebar-item-status"
                className="flex w-16 shrink-0 justify-end"
              >
                {isFeatureOff ? (
                  <StatusCaption>Admin</StatusCaption>
                ) : item.locked ? (
                  <StatusCaption>Pinned</StatusCaption>
                ) : (
                  <Switch
                    checked={!isHidden}
                    aria-label={`Show ${item.label}`}
                    onCheckedChange={(checked) =>
                      checked ? showItem(item.id) : hideItem(item.id)
                    }
                  />
                )}
              </div>
            </li>
          ))}
        </FramedList>
        <p className="text-xs text-muted-foreground">
          Account &amp; security and Sign out are in the account menu at the
          bottom of the sidebar.
        </p>
      </Section>

      <p aria-live="polite" className="sr-only">
        <span key={announcement.seq}>{announcement.text}</span>
      </p>
    </div>
  )
}

// There is no Save button: every change is written as it happens. The quiet
// "Saved" tick sits in the section's actions; a failed save gets an alert with
// the one recovery the page offers.
//
// The tick is deliberately not a live region. It changes twice per save and a
// keyboard reorder saves on every keystroke, so announcing it would bury each
// row's own "moved up, position 2 of 10" under "Saved". Only a save that needs
// the user speaks: the failure (the alert) and the retry that settles it
// (`onRetrySaved`).
const SaveStatus = () => {
  const { saveState } = useNavPreferences()
  return <SavedIndicator saved={saveState === 'saved'} announce={false} />
}

const SaveFailure: FC<{ onRetrySaved: () => void }> = ({ onRetrySaved }) => {
  const { saveState, retry } = useNavPreferences()
  const failed = saveState === 'error'
  // A retry is followed across the save it starts, so the button that started
  // it stays mounted throughout. A browser moves focus to the document body
  // when a focused element unmounts, so rendering the button away mid-save
  // would drop a keyboard user at the top of the page — and bring it back as a
  // new node to Tab to if the save failed again. This is the hazard the row
  // Move buttons avoid by staying put rather than going `disabled`.
  const [retrying, setRetrying] = useState(false)

  useEffect(() => {
    // The retry has an outcome once the store leaves `saving`: it worked (the
    // tick in the actions says so, and the page's live region speaks it,
    // because pressing Try again unmounts the alert and would otherwise leave a
    // screen reader with silence) or it failed again (the alert re-arms).
    if (retrying && (saveState === 'saved' || saveState === 'error')) {
      setRetrying(false)
      if (saveState === 'saved') onRetrySaved()
    }
  }, [retrying, saveState, onRetrySaved])

  if (!failed && !retrying) return null

  return (
    <Alert
      title={retrying ? 'Saving your changes…' : 'Couldn’t save your changes'}
      action={
        <Button
          type="button"
          variant="outline"
          size="sm"
          // Inert while its own save is in flight, without unmounting.
          aria-disabled={!failed}
          className={cn(!failed && 'opacity-60')}
          onClick={() => {
            if (!failed) return
            setRetrying(true)
            retry()
          }}
        >
          Try again
        </Button>
      }
    >
      {retrying
        ? 'Hold on while it is sent again.'
        : 'Your last change may not have reached your account.'}
    </Alert>
  )
}
