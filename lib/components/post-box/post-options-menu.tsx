import {
  Activity,
  AlertTriangle,
  BarChart3,
  Check,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Languages,
  SlidersHorizontal
} from 'lucide-react'
import {
  FC,
  KeyboardEvent,
  PointerEvent,
  ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState
} from 'react'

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
import { Input } from '@/lib/components/ui/input'
import { cn } from '@/lib/utils'
import {
  type LanguageOption,
  getLanguageName,
  getLanguageOption,
  getLanguageOptions,
  matchesLanguageQuery
} from '@/lib/utils/language/languageOptions'

interface Props {
  /** Disables everything that changes what is posted, e.g. while submitting. */
  disabled?: boolean

  /** The fitness file item exists only for a new, non-reply post. */
  showFitnessFile: boolean
  onChooseFitnessFile: () => void

  pollShowing: boolean
  /** A quote post cannot carry a poll. */
  quoting: boolean
  /** Replying to a Bluesky post locks visibility to public and disables polls/CW. */
  blueskyReply?: boolean
  /** Editing a Bluesky post: it has no poll or content warning to change. */
  blueskyOwnEdit?: boolean
  onTogglePoll: () => void

  contentWarningVisible: boolean
  onToggleContentWarning: () => void

  previewShowing: boolean
  onTogglePreview: () => void

  /** The post's language: the author's pick, else the Settings default. */
  language: string
  /** Settings' posting language, listed near the top of the picker. */
  defaultLanguage: string
  onLanguageChange: (language: string) => void

  /** The post's "Sensitive media": the author's pick, else the Settings default. */
  sensitive: boolean
  onToggleSensitive: () => void
  /** Media in the post now, for the switch's description. */
  mediaCount: number
  allMediaArePhotos: boolean
}

const QUOTE_POLL_EXPLANATION = 'A quote post cannot include a poll'
const BLUESKY_POLL_EXPLANATION = 'Not supported on Bluesky replies'
const BLUESKY_CW_EXPLANATION = 'Not supported on Bluesky replies'
const ITEM_CLASS = 'min-h-10 cursor-pointer gap-3 md:min-h-9'

/** What the "Sensitive media" switch does to the media the post holds now. */
export const getSensitiveMediaDescription = (
  mediaCount: number,
  allMediaArePhotos: boolean
): string => {
  if (mediaCount === 0) return 'Blur any media until tapped'
  const noun = allMediaArePhotos ? 'photo' : 'attachment'
  return mediaCount === 1
    ? `Blur the ${noun} until tapped`
    : `Blur the ${mediaCount} ${noun}s until tapped`
}

const MenuRowText: FC<{
  children: ReactNode
  description?: string
  labelId?: string
  descriptionId?: string
  /** Dims the label only, so a description beside it stays readable. */
  dimmed?: boolean
}> = ({ children, description, labelId, descriptionId, dimmed }) => (
  <span className="min-w-0 flex-1">
    <span id={labelId} className={cn('block', dimmed && 'opacity-50')}>
      {children}
    </span>
    {description ? (
      <span id={descriptionId} className="block text-xs text-muted-foreground">
        {description}
      </span>
    ) : null}
  </span>
)

/**
 * A purely visual switch indicator for the menu's `menuitemcheckbox` rows
 * (never a nested `role="switch"`).
 */
const SwitchIndicator: FC<{ checked: boolean; className?: string }> = ({
  checked,
  className
}) => (
  <span
    aria-hidden="true"
    data-state={checked ? 'checked' : 'unchecked'}
    className={cn(
      'inline-flex h-[1.15rem] w-8 shrink-0 items-center rounded-sm border border-input bg-control-off transition-colors data-[state=checked]:bg-primary',
      className
    )}
  >
    <span
      className={cn(
        'block size-4 rounded-[1px] bg-background transition-transform dark:bg-foreground',
        checked
          ? 'translate-x-[calc(100%-2px)] dark:bg-primary-foreground'
          : 'translate-x-0'
      )}
    />
  </span>
)

/**
 * The composer's "Post options" button and menu: what shapes a post beyond its
 * text, photos, emoji and visibility (which has its own chip beside Post, so
 * who will see a post is never hidden in a menu), grouped behind one toolbar
 * control so the toolbar stays on a single line at every width.
 */
export const PostOptionsMenu: FC<Props> = ({
  disabled,
  showFitnessFile,
  onChooseFitnessFile,
  pollShowing,
  quoting,
  blueskyReply = false,
  blueskyOwnEdit = false,
  onTogglePoll,
  contentWarningVisible,
  onToggleContentWarning,
  previewShowing,
  onTogglePreview,
  language,
  defaultLanguage,
  onLanguageChange,
  sensitive,
  onToggleSensitive,
  mediaCount,
  allMediaArePhotos
}) => {
  // The menu shows its rows, or the language list in their place.
  const [view, setView] = useState<'options' | 'language'>('options')
  const sensitiveLabelId = useId()
  const sensitiveDescriptionId = useId()
  const pollLabelId = useId()
  const pollDescriptionId = useId()
  const cwLabelId = useId()
  const cwDescriptionId = useId()
  const pollDisabledReason = blueskyReply
    ? BLUESKY_POLL_EXPLANATION
    : quoting
      ? QUOTE_POLL_EXPLANATION
      : undefined
  // Bluesky takes no change to a posted copy's sensitive label from here.
  const showSensitive = !blueskyOwnEdit
  const active =
    (!blueskyReply && (pollShowing || contentWarningVisible)) ||
    previewShowing ||
    (showSensitive && sensitive)
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (!open) setView('options')
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Post options"
          title="Post options"
          data-active={active ? 'true' : undefined}
          className={cn(
            'size-10 md:size-8',
            active
              ? 'bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary'
              : 'text-muted-foreground hover:text-foreground'
          )}
        >
          <SlidersHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        collisionPadding={16}
        className="w-72 max-w-[90vw]"
      >
        {view === 'language' ? (
          <LanguageMenuView
            language={language}
            defaultLanguage={defaultLanguage}
            onBack={() => setView('options')}
            onLanguageChange={onLanguageChange}
          />
        ) : (
          <>
            {showFitnessFile ? (
              <DropdownMenuItem
                disabled={disabled}
                onSelect={onChooseFitnessFile}
                className={ITEM_CLASS}
              >
                <Activity />
                <MenuRowText>Fitness file</MenuRowText>
              </DropdownMenuItem>
            ) : null}
            {blueskyOwnEdit ? null : (
              <>
                <DropdownMenuItem
                  role="menuitemcheckbox"
                  aria-checked={!blueskyReply && pollShowing}
                  // A quote post or Bluesky reply cannot carry a poll, so the item is
                  // disabled with an inline explanation.
                  disabled={disabled || Boolean(pollDisabledReason)}
                  // Name stays "Poll"; the explanation inside the row is only its
                  // description.
                  aria-labelledby={pollLabelId}
                  aria-describedby={
                    pollDisabledReason ? pollDescriptionId : undefined
                  }
                  onSelect={onTogglePoll}
                  className={cn(
                    ITEM_CLASS,
                    // While disabled with a reason, only the icon and label dim: the
                    // explanation is the part meant to be read.
                    pollDisabledReason && 'data-[disabled]:opacity-100',
                    !blueskyReply && pollShowing && 'text-primary-text'
                  )}
                >
                  <BarChart3
                    className={cn(
                      !blueskyReply && pollShowing && 'text-primary',
                      pollDisabledReason && 'opacity-50'
                    )}
                  />
                  <MenuRowText
                    description={pollDisabledReason}
                    labelId={pollLabelId}
                    descriptionId={pollDescriptionId}
                    dimmed={Boolean(pollDisabledReason)}
                  >
                    Poll
                  </MenuRowText>
                  {!blueskyReply && pollShowing ? (
                    <Check className="ml-auto size-4 text-primary" />
                  ) : null}
                </DropdownMenuItem>

                <DropdownMenuSeparator />

                <DropdownMenuItem
                  role="menuitemcheckbox"
                  aria-checked={!blueskyReply && contentWarningVisible}
                  disabled={disabled || blueskyReply}
                  aria-labelledby={cwLabelId}
                  aria-describedby={blueskyReply ? cwDescriptionId : undefined}
                  // A toggle keeps the menu open so the effect is visible at once.
                  onSelect={(event) => {
                    event.preventDefault()
                    onToggleContentWarning()
                  }}
                  className={cn(
                    ITEM_CLASS,
                    blueskyReply && 'data-[disabled]:opacity-100'
                  )}
                >
                  <AlertTriangle className={cn(blueskyReply && 'opacity-50')} />
                  <MenuRowText
                    description={
                      blueskyReply ? BLUESKY_CW_EXPLANATION : undefined
                    }
                    labelId={cwLabelId}
                    descriptionId={cwDescriptionId}
                    dimmed={blueskyReply}
                  >
                    Content warning
                  </MenuRowText>
                  <SwitchIndicator
                    checked={!blueskyReply && contentWarningVisible}
                    className="ml-auto"
                  />
                </DropdownMenuItem>
              </>
            )}
            {showSensitive ? (
              <DropdownMenuItem
                role="menuitemcheckbox"
                aria-checked={sensitive}
                disabled={disabled}
                aria-labelledby={sensitiveLabelId}
                aria-describedby={sensitiveDescriptionId}
                onSelect={(event) => {
                  event.preventDefault()
                  onToggleSensitive()
                }}
                className={ITEM_CLASS}
              >
                <EyeOff />
                <MenuRowText
                  description={getSensitiveMediaDescription(
                    mediaCount,
                    allMediaArePhotos
                  )}
                  labelId={sensitiveLabelId}
                  descriptionId={sensitiveDescriptionId}
                >
                  Sensitive media
                </MenuRowText>
                <SwitchIndicator checked={sensitive} className="ml-auto" />
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              role="menuitemcheckbox"
              aria-checked={previewShowing}
              onSelect={(event) => {
                event.preventDefault()
                onTogglePreview()
              }}
              className={ITEM_CLASS}
            >
              <Eye />
              <MenuRowText>Preview</MenuRowText>
              <SwitchIndicator checked={previewShowing} className="ml-auto" />
            </DropdownMenuItem>

            <DropdownMenuSeparator />

            <DropdownMenuItem
              disabled={disabled}
              aria-haspopup="menu"
              aria-label={`Language: ${getLanguageName(language)}`}
              // Opens the language list in the menu's place.
              onSelect={(event) => {
                event.preventDefault()
                setView('language')
              }}
              className={ITEM_CLASS}
            >
              <Languages />
              <MenuRowText>Language</MenuRowText>
              <span className="ml-auto truncate text-xs text-muted-foreground">
                {getLanguageName(language)}
              </span>
              <ChevronRight className="-ml-1" />
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface LanguageMenuViewProps {
  language: string
  defaultLanguage: string
  onBack: () => void
  onLanguageChange: (language: string) => void
}

/**
 * The Post options menu's language list: a back row, a search field and every
 * language, the post's own and the Settings default first. Picking one sets
 * the post's language and closes the menu.
 */
const LanguageMenuView: FC<LanguageMenuViewProps> = ({
  language,
  defaultLanguage,
  onBack,
  onLanguageChange
}) => {
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const options = useMemo(() => getLanguageOptions(), [])
  const shown = useMemo<LanguageOption[]>(() => {
    if (query.trim()) {
      return options.filter((option) => matchesLanguageQuery(option, query))
    }
    const pinned = [...new Set([language, defaultLanguage])]
    return [
      ...pinned.map(
        (code) =>
          options.find((option) => option.value === code) ??
          getLanguageOption(code)
      ),
      ...options.filter((option) => !pinned.includes(option.value))
    ]
  }, [options, query, language, defaultLanguage])

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  // Radix focuses a menu item under a moving pointer (and the menu when the
  // pointer leaves it), which would pull focus out of the search field while
  // the author types. While the field has focus, the pointer only highlights.
  const keepSearchFocus = (event: PointerEvent<HTMLElement>) => {
    if (document.activeElement === inputRef.current) event.preventDefault()
  }

  // Arrow up from the first language goes back to the search field.
  const onFirstItemKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'ArrowUp') return
    event.preventDefault()
    inputRef.current?.focus()
  }

  // The menu reads typed characters as a jump to an item; in the search field
  // they are the query. Arrow down moves into the list.
  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape' || event.key === 'Tab') return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      listRef.current
        ?.querySelector<HTMLElement>('[role="menuitemradio"]')
        ?.focus()
    }
    event.stopPropagation()
  }

  return (
    <>
      <DropdownMenuItem
        onSelect={(event) => {
          event.preventDefault()
          onBack()
        }}
        className={ITEM_CLASS}
      >
        <ChevronLeft />
        <span className="flex-1">Back</span>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuLabel className="px-2 pt-1 pb-0 text-sm font-medium">
        Language
      </DropdownMenuLabel>
      <div className="px-2 pt-1 pb-2">
        <Input
          ref={inputRef}
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onSearchKeyDown}
          placeholder="Search languages"
          aria-label="Search languages"
          autoComplete="off"
        />
      </div>
      <DropdownMenuGroup
        ref={listRef}
        aria-label="Languages"
        className="max-h-64 overflow-y-auto"
      >
        {shown.map((option, index) => {
          const selected = option.value === language
          return (
            <DropdownMenuItem
              key={option.value}
              role="menuitemradio"
              aria-checked={selected}
              onSelect={() => onLanguageChange(option.value)}
              onPointerMove={keepSearchFocus}
              onPointerLeave={keepSearchFocus}
              onKeyDown={index === 0 ? onFirstItemKeyDown : undefined}
              className={cn(
                ITEM_CLASS,
                // The highlight a pointer gives while the search field keeps
                // focus (Radix highlights by focus).
                'hover:bg-accent hover:text-accent-foreground dark:hover:bg-muted',
                selected &&
                  'bg-primary/10 text-primary-text focus:bg-primary/15 focus:text-primary-text dark:focus:bg-primary/15'
              )}
            >
              <span className="min-w-0 flex-1 truncate">
                {option.label}
                {option.nativeLabel ? (
                  <span className="ml-2 text-xs text-muted-foreground">
                    {option.nativeLabel}
                  </span>
                ) : null}
              </span>
              {selected ? (
                <Check className="ml-auto size-4 text-primary" />
              ) : null}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuGroup>
      {shown.length === 0 ? (
        <p role="status" className="px-2 py-3 text-sm text-muted-foreground">
          No languages match “{query.trim()}”
        </p>
      ) : null}
    </>
  )
}
