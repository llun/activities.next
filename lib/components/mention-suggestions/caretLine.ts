// What decides where a textarea puts its characters.
const COPIED_STYLES = [
  'direction',
  'fontFamily',
  'fontSize',
  'fontStyle',
  'fontWeight',
  'letterSpacing',
  'lineHeight',
  'paddingBottom',
  'paddingLeft',
  'paddingRight',
  'paddingTop',
  'tabSize',
  'textAlign',
  'textIndent',
  'textTransform',
  'wordSpacing'
] as const

/**
 * Where the character at `index` of a textarea is on screen. A textarea does
 * not say, so the text before it is laid out in a hidden copy of the same width.
 */
export const getCaretLineRect = (
  textarea: HTMLTextAreaElement,
  index: number
): DOMRect => {
  const box = textarea.getBoundingClientRect()
  const styles = window.getComputedStyle(textarea)
  const mirror = document.createElement('div')
  for (const name of COPIED_STYLES) mirror.style[name] = styles[name]
  Object.assign(mirror.style, {
    position: 'absolute',
    top: '0',
    left: '0',
    visibility: 'hidden',
    boxSizing: 'border-box',
    // Without the scrollbar, which takes its room from the text.
    width: `${textarea.clientWidth}px`,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'break-word'
  })
  mirror.textContent = textarea.value.slice(0, index)
  const mark = document.createElement('span')
  // The rest of the word, so it wraps where the textarea wraps it.
  mark.textContent = /^\S*/.exec(textarea.value.slice(index))?.[0] || '.'
  mirror.append(mark)
  document.body.append(mirror)
  // The first line of the mark: a long handle can break over two.
  const line = mark.getClientRects?.()[0] ?? mark.getBoundingClientRect()
  const origin = mirror.getBoundingClientRect()
  mirror.remove()
  return new DOMRect(
    box.left + textarea.clientLeft + line.left - origin.left,
    box.top + textarea.clientTop + line.top - origin.top - textarea.scrollTop,
    0,
    line.height
  )
}
