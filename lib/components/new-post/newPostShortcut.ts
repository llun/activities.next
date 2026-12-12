/**
 * The query the home-screen "New post" shortcut (`app/manifest.ts`) opens
 * `/app` with; `NewPostProvider` acts on it once and drops it.
 */
export const NEW_POST_QUERY_PARAM = 'new-post'
export const NEW_POST_SHORTCUT_URL = `/app?${NEW_POST_QUERY_PARAM}`

/**
 * Whether a keydown is the "n" shortcut that opens New post: a plain `n` (no
 * modifier, not held down, not mid-IME composition) pressed while focus is not
 * in a text field, and while no dialog or menu is open over the page (those
 * own the keyboard). Mastodon's web app uses the same key.
 */
export const isNewPostShortcut = (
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
  >,
  doc: Pick<Document, 'querySelector'> = document
): boolean => {
  if (event.defaultPrevented || event.repeat || event.isComposing) return false
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return false
  }
  if (event.key !== 'n' && event.key !== 'N') return false
  if (isTypingTarget(event.target)) return false
  return !doc.querySelector(
    '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'
  )
}

// Inputs nothing is typed into: `n` still means New post on them.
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
  if (element instanceof HTMLInputElement) {
    return !NON_TEXT_INPUT_TYPES.has(element.type)
  }
  return Boolean(
    element.closest(
      'textarea, select, [contenteditable=""], [contenteditable="true"]'
    )
  )
}
