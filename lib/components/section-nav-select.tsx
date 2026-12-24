'use client'

import { ChevronDown, type LucideIcon } from 'lucide-react'
import Link from 'next/link'

import { Button } from '@/lib/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/lib/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'

export interface SectionNavSelectTab<Id extends string> {
  id: Id
  label: string
  icon: LucideIcon
  /**
   * Makes the row a link: the view is another address (a profile's network),
   * not local state. Never prefetched, since such a view is a per-user route.
   */
  href?: string
}

interface SectionNavSelectProps<Id extends string> {
  /** Accessible name for the `<nav>` landmark (e.g. "Activity sections"). */
  label: string
  tabs: SectionNavSelectTab<Id>[]
  active: Id
  /** Called with the chosen tab; not needed when every tab has an `href`. */
  onChange?: (id: Id) => void
  /** The trigger's icon when it is not the active tab's (a filter's glyph). */
  triggerIcon?: LucideIcon
  /**
   * Below `sm` the trigger is an icon button. Its label stays for assistive
   * technology, and it takes the orange wash while any tab but the first (the
   * unfiltered view) is active, since the hidden label can no longer say so.
   */
  compact?: boolean
  /**
   * The trigger sits in a page header's action row beside its icon buttons
   * (Refresh): the shared control height like them (36px, 40px under a coarse
   * pointer) and, when compact, a padded icon pair rather than the tab
   * track's 44px square.
   */
  inActionRow?: boolean
  /** The menu edge that lines up with the trigger; `end` at a row's end. */
  align?: 'start' | 'end'
  /** Sizing for the `<nav>` wrapper. Defaults to the design's contained width. */
  className?: string
}

/**
 * The state-driven twin of `SectionNavDropdown`
 * (`@/lib/components/section-nav-dropdown`).
 *
 * Both render the design system's section sub-navigation chrome — an outline
 * trigger carrying the active tab's icon in `text-primary`, a sentence-case
 * label and a muted chevron, over a menu whose current row takes the signature
 * 10% orange wash. They differ only in what a row does: `SectionNavDropdown`
 * navigates (its tabs are `<Link>`s resolved from the pathname), while this one
 * switches a view held in local state, so its rows are menu items calling
 * `onChange` and the current one is marked with the boolean `aria-current`
 * rather than `aria-current="page"` — nothing here is a page. The exception
 * is a tab with an `href`: its row is a link and is marked as the page.
 *
 * Keep the two in step — including the active row's `text-primary-text`, which
 * both carry: a copy of this chrome is exactly what the fitness activity detail
 * and the gear detail page would otherwise each carry.
 */
export const SectionNavSelect = <Id extends string>({
  label,
  tabs,
  active,
  onChange,
  triggerIcon,
  compact = false,
  inActionRow = false,
  align = 'start',
  className
}: SectionNavSelectProps<Id>) => {
  const activeTab = tabs.find((tab) => tab.id === active) ?? tabs[0]
  if (!activeTab) return null
  const TriggerIcon = triggerIcon ?? activeTab.icon

  return (
    <nav
      aria-label={label}
      className={cn('w-full sm:max-w-[260px]', className)}
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          {/* The design's trigger is h-10 (40px) at every width (44px square below `sm` when compact); the shared Button default is 36px on fine pointers and 40px under a coarse one. In a header's action row it keeps that default, the height of the icon buttons beside it. */}
          <Button
            variant="outline"
            className={cn(
              'w-full justify-between',
              // Beside Refresh the trigger is a chrome control like it: the
              // hairline border in dark, not the outline variant's input border.
              inActionRow ? 'dark:border-border' : 'h-10',
              compact && 'max-sm:justify-center max-sm:gap-0.5 max-sm:px-0',
              // 44px square, the height of the tab track it sits beside; in
              // an action row, the icon pair at the icon buttons' height.
              compact && (inActionRow ? 'max-sm:w-14' : 'max-sm:size-11'),
              compact &&
                activeTab !== tabs[0] &&
                'max-sm:border-primary/40 max-sm:bg-primary/10 dark:max-sm:border-primary/40'
            )}
          >
            <span className="flex items-center gap-2">
              <TriggerIcon className="size-4 text-primary" />
              <span className={cn(compact && 'max-sm:sr-only')}>
                {activeTab.label}
              </span>
            </span>
            {/* Muted, unlike the label — the chevron is chrome, not content. */}
            <ChevronDown className="size-4 text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        {/* Tailwind v4 parenthesis syntax — the v3 `w-[--radix-…]` form emits
            `width: --radix-…` instead of `width: var(--radix-…)`, which the
            browser drops silently, leaving the menu narrower than its trigger.
            Guarded by lib/components/tailwindCssVariableSyntax.test.ts.

            `sideOffset={6}` is `SectionNavDropdown`'s gap: the two menus sit
            one above the other on a gear's page, so they open the same
            distance under their triggers rather than at the shared default
            of 4. */}
        <DropdownMenuContent
          align={align}
          sideOffset={6}
          className={cn(
            'w-(--radix-dropdown-menu-trigger-width)',
            // An icon-sized trigger is narrower than any row.
            compact && 'min-w-44'
          )}
        >
          {tabs.map((tab) => {
            const Icon = tab.icon
            const isActive = tab.id === activeTab.id
            // Every style lives in this one className so tailwind-merge
            // resolves it against the shared item defaults.
            const rowClassName = cn(
              'flex w-full items-center gap-2.5 rounded-lg px-3 py-2 font-medium',
              isActive && [
                // The design system's signature active state: a 10% orange
                // wash plus orange text. `text-primary-text`, not
                // `text-primary` — `--primary` is the icon/fill orange and
                // is under the AA floor as a foreground.
                'bg-primary/10 text-primary-text focus:bg-primary/10 focus:text-primary-text dark:focus:bg-primary/10',
                // "Held on focus" would otherwise make the focused current
                // row pixel-identical to its resting state, so a keyboard
                // user watching the highlight move down the list would see
                // it vanish on exactly one row. The ring keeps focus
                // visible there (WCAG 2.4.7).
                'focus:ring-2 focus:ring-primary/50'
              ]
            )
            const content = (
              <>
                {/* Naming the colour outright opts the icon out of the shared
                    rule that greys every un-coloured icon in a menu item. */}
                <Icon
                  className={cn(
                    'size-4',
                    isActive ? 'text-primary' : 'text-popover-foreground'
                  )}
                />
                {tab.label}
              </>
            )
            return tab.href ? (
              <DropdownMenuItem key={tab.id} asChild className={rowClassName}>
                <Link
                  href={tab.href}
                  prefetch={false}
                  aria-current={isActive ? 'page' : undefined}
                >
                  {content}
                </Link>
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem
                key={tab.id}
                onSelect={() => onChange?.(tab.id)}
                // State-driven row (nothing navigates), so the boolean form
                // rather than aria-current="page".
                aria-current={isActive ? 'true' : undefined}
                className={rowClassName}
              >
                {content}
              </DropdownMenuItem>
            )
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </nav>
  )
}
