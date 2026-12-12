'use client'

import * as DropdownMenuPrimitive from '@radix-ui/react-dropdown-menu'
import { CheckIcon, ChevronRightIcon } from 'lucide-react'
import * as React from 'react'

import { cn } from '@/lib/utils'

function DropdownMenu({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Root>) {
  return <DropdownMenuPrimitive.Root data-slot="dropdown-menu" {...props} />
}

function DropdownMenuPortal({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Portal>) {
  return (
    <DropdownMenuPrimitive.Portal data-slot="dropdown-menu-portal" {...props} />
  )
}

function DropdownMenuTrigger({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Trigger>) {
  return (
    <DropdownMenuPrimitive.Trigger
      data-slot="dropdown-menu-trigger"
      {...props}
    />
  )
}

function DropdownMenuContent({
  className,
  sideOffset = 4,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Content>) {
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        data-slot="dropdown-menu-content"
        sideOffset={sideOffset}
        className={cn(
          'bg-popover text-popover-foreground data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 max-h-(--radix-dropdown-menu-content-available-height) min-w-[8rem] origin-(--radix-dropdown-menu-content-transform-origin) overflow-x-hidden overflow-y-auto rounded-none border border-overlay-border p-1',
          className
        )}
        {...props}
      />
    </DropdownMenuPrimitive.Portal>
  )
}

function DropdownMenuGroup({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Group>) {
  return (
    <DropdownMenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />
  )
}

function DropdownMenuItem({
  className,
  inset,
  variant = 'default',
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Item> & {
  inset?: boolean
  variant?: 'default' | 'destructive'
}) {
  return (
    <DropdownMenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-inset={inset}
      data-variant={variant}
      className={cn(
        "focus:bg-accent focus:text-accent-foreground dark:focus:bg-muted data-[variant=destructive]:text-destructive-text data-[variant=destructive]:focus:bg-destructive/10 dark:data-[variant=destructive]:focus:bg-destructive/20 data-[variant=destructive]:focus:text-destructive-text data-[variant=destructive]:*:[svg]:!text-destructive-text [&_svg:not([class*='text-'])]:text-muted-foreground relative flex cursor-default items-center gap-2 rounded-none px-2 py-1.5 text-sm outline-none select-none pointer-coarse:min-h-11 data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[inset]:pl-8 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    />
  )
}

function DropdownMenuCheckboxItem({
  className,
  children,
  checked,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.CheckboxItem>) {
  return (
    <DropdownMenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      className={cn(
        "focus:bg-accent focus:text-accent-foreground dark:focus:bg-muted relative flex cursor-default items-center gap-2 rounded-none py-1.5 pr-2 pl-8 text-sm outline-none select-none pointer-coarse:min-h-11 data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      checked={checked}
      {...props}
    >
      <span className="pointer-events-none absolute left-2 flex size-3.5 items-center justify-center">
        <DropdownMenuPrimitive.ItemIndicator>
          <CheckIcon className="size-4" />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.CheckboxItem>
  )
}

function DropdownMenuRadioGroup({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioGroup>) {
  return (
    <DropdownMenuPrimitive.RadioGroup
      data-slot="dropdown-menu-radio-group"
      {...props}
    />
  )
}

function DropdownMenuRadioItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioItem>) {
  return (
    <DropdownMenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      className={cn(
        "focus:bg-accent focus:text-accent-foreground dark:focus:bg-muted relative flex cursor-default items-center gap-2 rounded-none py-1.5 pr-2 pl-8 text-sm outline-none select-none pointer-coarse:min-h-11 data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      <span className="pointer-events-none absolute left-2 flex size-3.5 items-center justify-center">
        <DropdownMenuPrimitive.ItemIndicator>
          <span className="block size-1.5 rounded-full bg-current" />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.RadioItem>
  )
}

function DropdownMenuLabel({
  className,
  inset,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Label> & {
  inset?: boolean
}) {
  return (
    <DropdownMenuPrimitive.Label
      data-slot="dropdown-menu-label"
      data-inset={inset}
      className={cn(
        'px-2 py-1.5 text-sm font-medium data-[inset]:pl-8',
        className
      )}
      {...props}
    />
  )
}

function DropdownMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Separator>) {
  return (
    <DropdownMenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn('bg-border -mx-1 my-1 h-px', className)}
      {...props}
    />
  )
}

function DropdownMenuShortcut({
  className,
  ...props
}: React.ComponentProps<'span'>) {
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      className={cn(
        'text-muted-foreground ml-auto text-xs tracking-widest font-mono tabular-nums',
        className
      )}
      {...props}
    />
  )
}

// Tailwind's `max-md` (`md` is 48rem), written as `max-width` so Safari before
// 16.4 (no range syntax) matches it too. Below it a menu takes most of the
// screen's width, so a submenu has no room beside it on either side: Radix can
// only flip it to the other side, where it opens off the screen's edge. There
// the submenu opens inline instead, as an indented group under its row.
const PHONE_QUERY = '(max-width: 47.99rem)'

const subscribeToPhoneQuery = (onChange: () => void) => {
  if (typeof window.matchMedia !== 'function') return () => {}
  const query = window.matchMedia(PHONE_QUERY)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

const isPhoneViewport = () =>
  typeof window.matchMedia === 'function' &&
  window.matchMedia(PHONE_QUERY).matches

const useIsPhoneViewport = () =>
  React.useSyncExternalStore(
    subscribeToPhoneQuery,
    isPhoneViewport,
    () => false
  )

interface InlineSubState {
  open: boolean
  setOpen: (open: boolean) => void
  contentId: string
}

// Set only while a `DropdownMenuSub` renders inline; its trigger and content
// read it to draw an expandable row and a group instead of Radix's floating
// submenu.
const InlineSubContext = React.createContext<InlineSubState | null>(null)

function DropdownMenuSub({
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Sub>) {
  const inline = useIsPhoneViewport()
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen)
  const contentId = React.useId()
  const open = openProp ?? uncontrolledOpen
  const inlineState = React.useMemo<InlineSubState>(
    () => ({
      open,
      setOpen: (next) => {
        if (openProp === undefined) setUncontrolledOpen(next)
        onOpenChange?.(next)
      },
      contentId
    }),
    [open, openProp, onOpenChange, contentId]
  )

  if (inline) {
    return (
      <InlineSubContext.Provider value={inlineState}>
        {children}
      </InlineSubContext.Provider>
    )
  }

  return (
    <DropdownMenuPrimitive.Sub
      data-slot="dropdown-menu-sub"
      open={openProp}
      defaultOpen={defaultOpen}
      onOpenChange={onOpenChange}
      {...props}
    >
      {children}
    </DropdownMenuPrimitive.Sub>
  )
}

const SUB_TRIGGER_CLASS =
  // `data-[disabled]:*` matches the three sibling item primitives above.
  // Radix already emits both `data-disabled` and `aria-disabled` on a
  // disabled SubTrigger and makes it inert (its onClick/onKeyDown return
  // early) — what was missing is any styling keyed to that attribute, so
  // it painted identically to the enabled row beside it and read as a
  // broken control rather than a disabled one. Upstream shadcn omits this
  // here too; only the sibling item primitives carry it.
  "focus:bg-accent focus:text-accent-foreground dark:focus:bg-muted data-[state=open]:bg-accent data-[state=open]:text-accent-foreground dark:data-[state=open]:bg-muted [&_svg:not([class*='text-'])]:text-muted-foreground flex cursor-default items-center gap-2 rounded-none px-2 py-1.5 text-sm outline-none select-none pointer-coarse:min-h-11 data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[inset]:pl-8 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"

function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  onKeyDown,
  onSelect,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubTrigger> & {
  inset?: boolean
}) {
  const inlineSub = React.useContext(InlineSubContext)

  if (inlineSub) {
    const { open, setOpen, contentId } = inlineSub
    return (
      // A plain item that expands its group in place. `onSelect` keeps the
      // menu open; the arrow keys mirror a floating submenu's (right opens,
      // left closes).
      <DropdownMenuPrimitive.Item
        {...props}
        data-slot="dropdown-menu-sub-trigger"
        data-inset={inset}
        data-state={open ? 'open' : 'closed'}
        aria-expanded={open}
        id={`${contentId}-trigger`}
        aria-controls={open ? contentId : undefined}
        className={cn(SUB_TRIGGER_CLASS, className)}
        onSelect={(event) => {
          event.preventDefault()
          setOpen(!open)
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event)
          // Radix's own handler skips a disabled item; this one runs first.
          if (event.defaultPrevented || props.disabled) return
          if (event.key === 'ArrowRight' && !open) {
            event.preventDefault()
            setOpen(true)
          } else if (event.key === 'ArrowLeft' && open) {
            event.preventDefault()
            setOpen(false)
          }
        }}
      >
        {children}
        <ChevronRightIcon
          className={cn(
            'ml-auto size-4 transition-transform',
            open && 'rotate-90'
          )}
        />
      </DropdownMenuPrimitive.Item>
    )
  }

  return (
    <DropdownMenuPrimitive.SubTrigger
      data-slot="dropdown-menu-sub-trigger"
      data-inset={inset}
      className={cn(SUB_TRIGGER_CLASS, className)}
      onKeyDown={onKeyDown}
      onSelect={onSelect}
      {...props}
    >
      {children}
      <ChevronRightIcon className="ml-auto size-4" />
    </DropdownMenuPrimitive.SubTrigger>
  )
}

/**
 * Beside its row on desktop. On a phone (see `PHONE_QUERY`) it opens inline as
 * an indented group under the row, and `className`, `style` and the
 * positioning props are left out: they size and place the floating panel.
 */
function DropdownMenuSubContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubContent>) {
  const inlineSub = React.useContext(InlineSubContext)

  if (inlineSub) {
    if (!inlineSub.open) return null
    return (
      <DropdownMenuPrimitive.Group
        id={inlineSub.contentId}
        aria-labelledby={`${inlineSub.contentId}-trigger`}
        data-slot="dropdown-menu-sub-content"
        data-inline=""
        className="border-border my-1 ml-4 border-l pl-1"
      >
        {children}
      </DropdownMenuPrimitive.Group>
    )
  }

  return (
    <DropdownMenuPrimitive.SubContent
      data-slot="dropdown-menu-sub-content"
      className={cn(
        'bg-popover text-popover-foreground data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 min-w-[8rem] origin-(--radix-dropdown-menu-content-transform-origin) overflow-hidden rounded-none border border-overlay-border p-1',
        className
      )}
      {...props}
    >
      {children}
    </DropdownMenuPrimitive.SubContent>
  )
}

export {
  DropdownMenu,
  DropdownMenuPortal,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent
}
