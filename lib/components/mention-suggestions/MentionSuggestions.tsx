'use client'

import {
  FC,
  RefObject,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState
} from 'react'

import { searchAccounts } from '@/lib/client'
import { AccountHandle } from '@/lib/components/actors/AccountHandle'
import { Avatar, AvatarFallback, AvatarImage } from '@/lib/components/ui/avatar'
import {
  Popover,
  PopoverAnchor,
  PopoverContent
} from '@/lib/components/ui/popover'
import type { Account as MastodonAccount } from '@/lib/types/mastodon/account'
import { cn } from '@/lib/utils'

import { getCaretLineRect } from './caretLine'
import {
  type MentionToken,
  findMentionToken,
  getMentionHandle,
  matchesMention
} from './mentionToken'

export const MENTION_SEARCH_DEBOUNCE_MS = 200
const MAX_SUGGESTIONS = 5
// More than are shown: the search also answers with people whose bio has the
// word, which are left out.
const SEARCH_LIMIT = 15

// What the textarea says while the list is open; closed, it is a plain text box
// again. It stays a (multi-line) text box throughout: a combobox is one line,
// and a textarea may not be one.
const LIST_ATTRIBUTES = [
  'aria-autocomplete',
  'aria-haspopup',
  'aria-controls',
  'aria-activedescendant'
]

// Android keyboards compose every word, Latin ones too, so there an unfinished
// composition is ordinary typing. Elsewhere it is an input method at work.
const composesWhileTyping = () => /Android/i.test(navigator.userAgent)

const nameOf = (account: MastodonAccount) =>
  account.display_name || account.username

interface OpenList {
  token: MentionToken
  accounts: MastodonAccount[]
}

export interface MentionSuggestionsProps {
  textareaRef: RefObject<HTMLTextAreaElement | null>
  /** The author's own host: `@name` alone means somebody there. */
  authorDomain: string
  /** False while the composer is kept mounted out of sight. */
  isVisible?: boolean
}

/**
 * Suggests people while a handle is typed in the textarea. It listens to the
 * textarea itself and types the chosen handle into it, so a composer only
 * renders it (through `LazyMentionSuggestions`) and hears an ordinary change.
 */
export const MentionSuggestions: FC<MentionSuggestionsProps> = ({
  textareaRef,
  authorDomain,
  isVisible = true
}) => {
  const listId = useId()
  // By person, not by place: a screen reader reads the chosen one again only
  // when this id changes.
  const optionId = ({ id }: MastodonAccount) => `${listId}-${id}`
  const [list, setList] = useState<OpenList | null>(null)
  const [activeId, setActiveId] = useState<string | null>(null)
  const activeIndex = Math.max(
    0,
    list?.accounts.findIndex(({ id }) => id === activeId) ?? 0
  )
  // The `@` whose list was closed on purpose, or already answered.
  const doneAtRef = useRef<number | null>(null)
  const queryRef = useRef<string | null>(null)
  const timerRef = useRef<number | undefined>(undefined)
  const abortRef = useRef<AbortController | null>(null)

  const close = () => {
    window.clearTimeout(timerRef.current)
    abortRef.current?.abort()
    queryRef.current = null
    setList(null)
    setActiveId(null)
  }

  const readToken = () => {
    const textarea = textareaRef.current
    if (!textarea || document.activeElement !== textarea) return null
    const { value, selectionStart, selectionEnd } = textarea
    return selectionStart === selectionEnd
      ? findMentionToken(value, selectionStart)
      : null
  }

  const showMatches = (accounts: MastodonAccount[], token: MentionToken) => {
    const matches = accounts
      .filter((account) =>
        matchesMention(account, token.query, window.location.host)
      )
      .slice(0, MAX_SUGGESTIONS)
    setList(matches.length > 0 ? { token, accounts: matches } : null)
  }

  const search = async (query: string) => {
    const controller = new AbortController()
    abortRef.current = controller
    // Offline, or refused: there is simply nothing to suggest.
    const accounts = await searchAccounts({
      q: query,
      limit: SEARCH_LIMIT,
      // Only people the server knows. Looking a handle up on its host at every
      // pause would ask half-typed hosts; a full handle needs no suggestion.
      resolve: false,
      signal: controller.signal
    }).catch(() => [])
    if (controller.signal.aborted) return
    const token = readToken()
    if (token?.query === query) showMatches(accounts, token)
    // The text was replaced meanwhile (sent, or another draft).
    else close()
  }

  const onTyped = () => {
    const token = readToken()
    if (!token) doneAtRef.current = null
    if (!token || token.start === doneAtRef.current) {
      close()
      return
    }
    if (token.query === queryRef.current) return
    // What is shown must always answer what is written: until the new answer is
    // here, only those of the old one that still match.
    if (live.current.list) showMatches(live.current.list.accounts, token)
    window.clearTimeout(timerRef.current)
    abortRef.current?.abort()
    queryRef.current = token.query
    timerRef.current = window.setTimeout(
      () => void search(token.query),
      MENTION_SEARCH_DEBOUNCE_MS
    )
  }

  const pick = (account: MastodonAccount) => {
    const textarea = textareaRef.current
    const token = readToken()
    close()
    if (!textarea || textarea.readOnly || !token) return
    doneAtRef.current = token.start
    const handle = getMentionHandle(account, authorDomain, window.location.host)
    const spaced = /^\s/.test(textarea.value.slice(token.end))
    const text = `@${handle}${spaced ? '' : ' '}`
    textarea.setSelectionRange(token.start, token.end)
    // As if typed, which keeps the browser's own undo. Where the command is
    // missing the text still goes in.
    if (!document.execCommand?.('insertText', false, text)) {
      textarea.setRangeText(text, token.start, token.end, 'end')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    }
  }

  const onKeyDown = (event: KeyboardEvent) => {
    const { list: open, activeIndex: index } = live.current
    // The input method's own Enter, Tab and arrows.
    if (!open || event.isComposing || event.keyCode === 229) return
    // Cmd/Ctrl+Enter sends the post, Shift+Enter breaks the line.
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
      if (event.key === 'Enter') close()
      return
    }
    const { accounts } = open
    const move = (by: number) =>
      setActiveId(accounts[(index + by + accounts.length) % accounts.length].id)
    if (event.key === 'ArrowDown') move(1)
    else if (event.key === 'ArrowUp') move(-1)
    else if (event.key === 'Enter' || event.key === 'Tab') pick(accounts[index])
    else if (event.key === 'Escape') {
      doneAtRef.current = open.token.start
      close()
    } else return
    event.preventDefault()
    // Neither the composer nor a dialog around it hears this key.
    event.stopPropagation()
  }

  // The caret left the handle without typing.
  const onCaretMoved = () => {
    if (queryRef.current !== null && readToken()?.query !== queryRef.current) {
      close()
    }
  }

  // The listeners outlive the render that added them.
  const live = useRef({
    list,
    activeIndex,
    onTyped,
    onKeyDown,
    onCaretMoved,
    close
  })
  live.current = { list, activeIndex, onTyped, onKeyDown, onCaretMoved, close }

  useEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return
    const onInput = (event: Event) => {
      const { isComposing, inputType } = event as InputEvent
      if (isComposing && !composesWhileTyping()) return
      // A pasted handle is already whole.
      if (/^insertFrom(Paste|Drop)/.test(inputType)) live.current.close()
      else live.current.onTyped()
    }
    const onKey = (event: KeyboardEvent) => live.current.onKeyDown(event)
    const onCompositionEnd = () => live.current.onTyped()
    const onMoved = () => live.current.onCaretMoved()
    const onBlur = () => live.current.close()
    textarea.addEventListener('input', onInput)
    textarea.addEventListener('compositionend', onCompositionEnd)
    textarea.addEventListener('keydown', onKey)
    textarea.addEventListener('keyup', onMoved)
    textarea.addEventListener('click', onMoved)
    textarea.addEventListener('blur', onBlur)
    // Loaded after the `@` that asked for it.
    live.current.onTyped()
    return () => {
      live.current.close()
      textarea.removeEventListener('input', onInput)
      textarea.removeEventListener('compositionend', onCompositionEnd)
      textarea.removeEventListener('keydown', onKey)
      textarea.removeEventListener('keyup', onMoved)
      textarea.removeEventListener('click', onMoved)
      textarea.removeEventListener('blur', onBlur)
    }
  }, [textareaRef])

  // Not every browser takes focus (and so blurs) with a dialog that goes away,
  // and an open list would keep Escape from the page.
  useEffect(() => {
    if (!isVisible) live.current.close()
  }, [isVisible])

  const isOpen = list !== null
  useEffect(() => {
    const textarea = textareaRef.current
    if (!textarea || !list) return
    const values = {
      'aria-autocomplete': 'list',
      'aria-haspopup': 'listbox',
      'aria-controls': listId,
      'aria-activedescendant': optionId(list.accounts[activeIndex])
    }
    for (const [name, value] of Object.entries(values)) {
      textarea.setAttribute(name, value)
    }
    document
      .getElementById(values['aria-activedescendant'])
      ?.scrollIntoView?.({ block: 'nearest' })
  }, [textareaRef, listId, activeIndex, list])
  useEffect(() => {
    const textarea = textareaRef.current
    if (!textarea || !isOpen) return
    return () => {
      for (const name of LIST_ATTRIBUTES) textarea.removeAttribute(name)
    }
  }, [textareaRef, isOpen])

  // The line the handle starts on, so the list never covers what is typed. A
  // new object when that line can have moved makes the popover measure again.
  const token = list?.token
  const anchor = useMemo(
    () => ({
      current: {
        // Lets the popover follow the page, the dialog and the textarea.
        contextElement: textareaRef.current ?? undefined,
        getBoundingClientRect: () => {
          const textarea = textareaRef.current
          return textarea && token
            ? getCaretLineRect(textarea, token.start)
            : new DOMRect()
        }
      }
    }),
    [textareaRef, token]
  )

  const count = list?.accounts.length ?? 0
  return (
    <>
      <p role="status" className="sr-only">
        {count > 0
          ? `${count} ${count === 1 ? 'person' : 'people'} found. Up and Down choose, Enter adds.`
          : ''}
      </p>
      <Popover open={isOpen} onOpenChange={(open) => !open && close()}>
        <PopoverAnchor virtualRef={anchor} />
        {list ? (
          <PopoverContent
            // Inside an open dialog the page behind it is inert.
            container={textareaRef.current?.closest<HTMLElement>(
              '[role="dialog"]'
            )}
            id={listId}
            role="listbox"
            aria-label="People"
            align="start"
            collisionPadding={8}
            className="max-h-(--radix-popover-content-available-height) w-80 max-w-(--radix-popover-content-available-width) overflow-y-auto p-1"
            // Focus never leaves the textarea.
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            // Escape is read on the textarea, with the other keys.
            onEscapeKeyDown={(event) => event.preventDefault()}
            onMouseDown={(event) => event.preventDefault()}
          >
            {list.accounts.map((account, index) => (
              <div
                key={account.id}
                id={optionId(account)}
                role="option"
                aria-selected={index === activeIndex}
                onClick={() => pick(account)}
                className={cn(
                  'flex min-h-11 cursor-pointer items-center gap-3 px-2 py-1.5 select-none hover:bg-accent dark:hover:bg-muted',
                  index === activeIndex &&
                    'bg-accent text-accent-foreground dark:bg-muted forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[Highlight]'
                )}
              >
                <Avatar className="size-8 shrink-0">
                  {account.avatar ? (
                    <AvatarImage src={account.avatar} alt="" />
                  ) : null}
                  <AvatarFallback className="text-xs">
                    {[...nameOf(account)][0]?.toUpperCase()}
                  </AvatarFallback>
                </Avatar>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {nameOf(account)}
                  </span>
                  <AccountHandle handle={account.acct} className="text-xs" />
                </span>
              </div>
            ))}
          </PopoverContent>
        ) : null}
      </Popover>
    </>
  )
}
