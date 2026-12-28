import {
  AtSign,
  Ban,
  Check,
  ChevronDown,
  CircleDashed,
  Globe,
  Lock,
  type LucideIcon,
  Unlock,
  Users
} from 'lucide-react'
import { FC, useId } from 'react'

import { Button } from '@/lib/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/lib/components/ui/dropdown-menu'
import type { QuoteApprovalPolicy } from '@/lib/types/domain/status'
import { cn } from '@/lib/utils'
import { MastodonVisibility } from '@/lib/utils/getVisibility'
import {
  VISIBILITY_HINTS,
  VISIBILITY_LABELS,
  VISIBILITY_ORDER
} from '@/lib/utils/visibilityText'

interface Props {
  /** Undefined: the author's Posting privacy, which is not known here (yet). */
  visibility?: MastodonVisibility
  onVisibilityChange: (visibility: MastodonVisibility) => void
  disabled?: boolean
  /**
   * With its handler, the menu also offers "Who can quote" (the composer).
   * Undefined there: the author's setting, which is not known here (yet).
   */
  quotePolicy?: QuoteApprovalPolicy
  onQuotePolicyChange?: (policy: QuoteApprovalPolicy) => void
  /** Which edge of the trigger the menu lines up with. */
  align?: 'start' | 'end'
  /**
   * `chip` (default) is the composer's quiet ghost chip; `field` is the
   * outlined, select-like control a settings form row uses, so it reads as an
   * input beside the form's other fields.
   */
  appearance?: 'chip' | 'field'
  className?: string
  /**
   * When set, the chip only shows the current choice and cannot open: the
   * reason is its description and tooltip. It stays focusable (aria-disabled,
   * not disabled) so the reason can be found from the keyboard.
   */
  readOnlyReason?: string
}

const VISIBILITY_ICONS: Record<MastodonVisibility, LucideIcon> = {
  public: Globe,
  unlisted: Unlock,
  private: Lock,
  direct: AtSign
}

// Names and hints come from the one shared wording (`visibilityText.ts`).
export const VISIBILITY_OPTIONS: {
  value: MastodonVisibility
  label: string
  Icon: LucideIcon
  description: string
}[] = VISIBILITY_ORDER.map((value) => ({
  value,
  label: VISIBILITY_LABELS[value],
  Icon: VISIBILITY_ICONS[value],
  description: VISIBILITY_HINTS[value]
}))

// Names no audience: the composer does not know which one the setting holds.
const UNKNOWN_DEFAULT_OPTION = {
  label: 'Default',
  Icon: CircleDashed,
  description: 'Uses the posting privacy saved in your settings'
}

export const QUOTE_POLICY_OPTIONS: {
  value: QuoteApprovalPolicy
  label: string
  Icon: LucideIcon
}[] = [
  { value: 'public', label: 'Anyone', Icon: Globe },
  { value: 'followers', label: 'Followers', Icon: Users },
  { value: 'nobody', label: 'No one', Icon: Ban }
]

interface MenuOptionsProps {
  visibility?: MastodonVisibility
  onVisibilityChange: (visibility: MastodonVisibility) => void
  quotePolicy?: QuoteApprovalPolicy
  onQuotePolicyChange?: (policy: QuoteApprovalPolicy) => void
}

/**
 * The visibility choices and, when it has a handler (the composer's visibility
 * chip), the "Who can quote" choices. Without one the same list
 * renders with no quote section.
 */
export const VisibilityMenuOptions: FC<MenuOptionsProps> = ({
  visibility,
  onVisibilityChange,
  quotePolicy,
  onQuotePolicyChange
}) => {
  const quoteLabelId = useId()

  return (
    <>
      {/* Distinct radio sets: the visibility group and the quote-policy group
            each track their own single selection, so they must be separate,
            named groups rather than one flat run of menuitemradios. */}
      <DropdownMenuGroup aria-label="Visibility">
        {VISIBILITY_OPTIONS.map((option) => {
          const active = option.value === visibility
          const { Icon } = option
          return (
            <DropdownMenuItem
              key={option.value}
              role="menuitemradio"
              aria-checked={active}
              onSelect={() => onVisibilityChange(option.value)}
              className={cn(
                'flex cursor-pointer items-start gap-2.5',
                active &&
                  'bg-primary/10 text-primary-text focus:bg-primary/15 focus:text-primary-text dark:focus:bg-primary/15'
              )}
            >
              <Icon
                className={cn(
                  'mt-0.5 size-4',
                  active ? 'text-primary' : 'text-muted-foreground'
                )}
              />
              <span className="min-w-0 flex-1">
                <span
                  className={cn(
                    'block font-medium',
                    active && 'text-primary-text'
                  )}
                >
                  {option.label}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {option.description}
                </span>
              </span>
              {active ? (
                <Check className="mt-0.5 ml-auto size-4 text-primary" />
              ) : null}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuGroup>

      {onQuotePolicyChange ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuGroup aria-labelledby={quoteLabelId}>
            <DropdownMenuLabel
              id={quoteLabelId}
              className="px-2 py-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase"
            >
              {quotePolicy ? 'Who can quote' : 'Who can quote: default'}
            </DropdownMenuLabel>
            {QUOTE_POLICY_OPTIONS.map((option) => {
              const active = option.value === quotePolicy
              const { Icon } = option
              return (
                <DropdownMenuItem
                  key={option.value}
                  role="menuitemradio"
                  aria-checked={active}
                  onSelect={() => onQuotePolicyChange(option.value)}
                  className={cn(
                    'flex min-h-10 cursor-pointer items-center gap-2.5 md:min-h-0',
                    active &&
                      'bg-primary/10 text-primary-text focus:bg-primary/15 focus:text-primary-text dark:focus:bg-primary/15'
                  )}
                >
                  <Icon
                    className={cn(
                      'size-4',
                      active ? 'text-primary' : 'text-muted-foreground'
                    )}
                  />
                  <span
                    className={cn(
                      'min-w-0 flex-1 font-medium',
                      active && 'text-primary-text'
                    )}
                  >
                    {option.label}
                  </span>
                  {active ? (
                    <Check className="ml-auto size-4 text-primary" />
                  ) : null}
                </DropdownMenuItem>
              )
            })}
          </DropdownMenuGroup>
        </>
      ) : null}
    </>
  )
}

/**
 * The visibility chip: the current choice's icon and name, always shown, that
 * opens the choices. In the composer it sits beside Post and also offers "Who
 * can quote"; a restricted quote policy shows after the name as its own icon,
 * with the words for assistive technology.
 */
export const VisibilitySelector: FC<Props> = ({
  visibility,
  onVisibilityChange,
  disabled,
  quotePolicy,
  onQuotePolicyChange,
  align = 'start',
  appearance = 'chip',
  className,
  readOnlyReason
}) => {
  const reasonId = useId()
  const currentOption =
    VISIBILITY_OPTIONS.find((opt) => opt.value === visibility) ??
    UNKNOWN_DEFAULT_OPTION
  const CurrentIcon = currentOption.Icon
  const restrictedQuote =
    (onQuotePolicyChange || readOnlyReason) &&
    quotePolicy &&
    quotePolicy !== 'public'
      ? QUOTE_POLICY_OPTIONS.find((option) => option.value === quotePolicy)
      : undefined
  // A known visibility beside an unknown quote policy: unmarked, the chip would
  // read as quotable by anyone.
  const isQuoteUnknown =
    onQuotePolicyChange && !readOnlyReason && visibility && !quotePolicy
  const QuoteIcon = isQuoteUnknown
    ? UNKNOWN_DEFAULT_OPTION.Icon
    : restrictedQuote?.Icon

  const triggerLabel = restrictedQuote
    ? `Set visibility, current: ${currentOption.label}, ${restrictedQuote.label} can quote`
    : `Set visibility, current: ${currentOption.label}${isQuoteUnknown ? ', default for who can quote' : ''}`

  if (readOnlyReason) {
    return (
      <>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-disabled="true"
          aria-describedby={reasonId}
          title={readOnlyReason}
          aria-label={
            restrictedQuote
              ? `Visibility: ${currentOption.label}, ${restrictedQuote.label} can quote`
              : `Visibility: ${currentOption.label}`
          }
          onClick={(event) => event.preventDefault()}
          className={cn(
            'cursor-default gap-1.5 px-2.5 text-xs font-medium text-muted-foreground hover:bg-transparent hover:text-muted-foreground',
            className
          )}
        >
          <CurrentIcon className="size-4" aria-hidden="true" />
          <span>{currentOption.label}</span>
          {QuoteIcon ? (
            <QuoteIcon aria-hidden="true" className="size-3.5 text-primary" />
          ) : null}
        </Button>
        <span id={reasonId} className="sr-only">
          {readOnlyReason}
        </span>
      </>
    )
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant={appearance === 'field' ? 'outline' : 'ghost'}
          size={appearance === 'field' ? 'default' : 'sm'}
          disabled={disabled}
          title={currentOption.description}
          aria-label={triggerLabel}
          data-appearance={appearance}
          className={cn(
            appearance === 'field'
              ? 'min-w-44 justify-start gap-2 bg-background px-3 text-sm font-normal text-foreground'
              : 'gap-1.5 px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground',
            className
          )}
        >
          <CurrentIcon className="size-4" aria-hidden="true" />
          <span
            className={appearance === 'field' ? 'flex-1 text-left' : undefined}
          >
            {currentOption.label}
          </span>
          {QuoteIcon ? (
            <QuoteIcon aria-hidden="true" className="size-3.5 text-primary" />
          ) : null}
          <ChevronDown className="size-3.5" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        collisionPadding={16}
        className="max-h-(--radix-dropdown-menu-content-available-height) w-64 max-w-[90vw] overflow-y-auto"
      >
        <VisibilityMenuOptions
          visibility={visibility}
          onVisibilityChange={onVisibilityChange}
          quotePolicy={quotePolicy}
          onQuotePolicyChange={onQuotePolicyChange}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
