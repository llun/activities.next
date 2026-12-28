export type PageShortcut = 'new-post' | 'next' | 'previous' | 'open' | 'help'

/** A post `j` and `k` stop at; the value is the post's id. */
export const POST_ROW_SELECTOR = '[data-post-row]'

/**
 * On the one row `j` or `k` moved to, when it has something to open
 * (`postNavigation.ts` sets it): Enter works there only.
 */
export const ENTER_OPENS = 'data-enter-opens'

const SHORTCUTS: Partial<Record<string, PageShortcut>> = {
  n: 'new-post',
  j: 'next',
  k: 'previous',
  enter: 'open',
  '?': 'help'
}

/**
 * The page shortcut a keydown stands for, or null. The one guard for all of
 * them: no Ctrl, Cmd or Alt (Shift only for `?`, which most layouts need it
 * for), not mid-IME composition, not while typing, and not while a dialog,
 * menu or the photo viewer is open over the page (those own the keyboard).
 * Only `j` and `k` repeat while held, and Enter counts only on a post `j` or
 * `k` moved to, never on a link or button in it. `n`, `j`, `k` and `?`
 * are the keys Mastodon's web app uses.
 */
export const getPageShortcut = (
  event: Pick<
    KeyboardEvent,
    | 'key'
    | 'altKey'
    | 'ctrlKey'
    | 'metaKey'
    | 'shiftKey'
    | 'repeat'
    | 'isComposing'
    | 'defaultPrevented'
    | 'target'
  >
): PageShortcut | null => {
  // Browser autofill sends keydowns with no key.
  const shortcut = SHORTCUTS[event.key?.toLowerCase()]
  if (!shortcut || event.defaultPrevented || event.isComposing) return null
  if (event.altKey || event.ctrlKey || event.metaKey) return null
  if (event.shiftKey && shortcut !== 'help') return null
  if (event.repeat && shortcut !== 'next' && shortcut !== 'previous') {
    return null
  }
  if (
    shortcut === 'open' &&
    !(event.target as Element | null)?.matches?.(`[${ENTER_OPENS}]`)
  ) {
    return null
  }
  return isKeyboardTaken(event.target) ? null : shortcut
}

/** Something is being typed into, or a dialog or menu is open. */
export const isKeyboardTaken = (target: EventTarget | null): boolean =>
  isTypingTarget(target) ||
  Boolean(
    document.querySelector(
      '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'
    )
  )

// Inputs nothing is typed into: the shortcuts still work on them.
const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'image',
  'radio',
  'range',
  'reset',
  'submit'
])

const isTypingTarget = (target: EventTarget | null): boolean => {
  if (!target || typeof (target as Element).closest !== 'function') {
    return false
  }
  const element = target as HTMLElement
  if (element.isContentEditable) return true
  // Before the input types: a closed select picks an option by its letters.
  if (
    element.closest(
      'textarea, select, [role="combobox"], [contenteditable=""], [contenteditable="true"]'
    )
  ) {
    return true
  }
  return (
    element instanceof HTMLInputElement &&
    !NON_TEXT_INPUT_TYPES.has(element.type)
  )
}
