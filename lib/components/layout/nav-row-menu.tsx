'use client'

import { ChevronDown, ChevronUp, EyeOff, Lock, PanelLeft } from 'lucide-react'
import Link from 'next/link'
import { useRef } from 'react'

import { type NavItem } from '@/lib/components/layout/nav-items'
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator
} from '@/lib/components/ui/dropdown-menu'

// The drag rides in this chunk: like the menu, it is code only someone
// rearranging their navigation needs.
export { startDragReorder } from '@/lib/components/drag-reorder/dragReorder'

export interface NavRowMenuContentProps {
  item: NavItem
  canMoveUp: boolean
  canMoveDown: boolean
  onMoveUp: () => void
  onMoveDown: () => void
  onHide: () => void
  onNavigate?: () => void
}

/** What the grip on a sidebar row opens. The sidebar loads it lazily. */
export const NavRowMenuContent = ({
  item,
  canMoveUp,
  canMoveDown,
  onMoveUp,
  onMoveDown,
  onHide,
  onNavigate
}: NavRowMenuContentProps) => {
  // Hiding takes this row out of the navigation, and its grip with it, so the
  // menu's own restore would put focus on a detached node — which lands the
  // user on <body>. The sidebar focuses the row's new home instead; this gets
  // out of its way. Every other close keeps the default restore, which is right
  // because the grip is still there: Escape, a click outside, or a move.
  const isHidingRef = useRef(false)

  return (
    <DropdownMenuContent
      align="start"
      className="w-56"
      onCloseAutoFocus={(event) => {
        if (!isHidingRef.current) return
        isHidingRef.current = false
        event.preventDefault()
      }}
    >
      <DropdownMenuItem disabled={!canMoveUp} onSelect={onMoveUp}>
        <ChevronUp className="h-4 w-4" />
        Move up
      </DropdownMenuItem>
      <DropdownMenuItem disabled={!canMoveDown} onSelect={onMoveDown}>
        <ChevronDown className="h-4 w-4" />
        Move down
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      {item.locked ? (
        <DropdownMenuItem disabled>
          <Lock className="h-4 w-4" />
          Always shown
        </DropdownMenuItem>
      ) : (
        <DropdownMenuItem
          onSelect={() => {
            isHidingRef.current = true
            onHide()
          }}
        >
          <EyeOff className="h-4 w-4" />
          Hide from navigation
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      {/* The manager is the one place that lists hidden items and resets
          the lot. */}
      <DropdownMenuItem asChild>
        <Link href="/settings/sidebar" prefetch={false} onClick={onNavigate}>
          <PanelLeft className="h-4 w-4" />
          Customize sidebar
        </Link>
      </DropdownMenuItem>
    </DropdownMenuContent>
  )
}
