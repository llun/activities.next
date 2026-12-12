/**
 * @vitest-environment jsdom
 */
import { isNewPostShortcut } from './newPostShortcut'

const press = (init: KeyboardEventInit = {}, target?: EventTarget) => {
  const event = new KeyboardEvent('keydown', { key: 'n', ...init })
  Object.defineProperty(event, 'target', { value: target ?? document.body })
  return event
}

describe('isNewPostShortcut', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('takes a plain n, either case, outside a text field', () => {
    expect(isNewPostShortcut(press())).toBe(true)
    expect(isNewPostShortcut(press({ key: 'N' }))).toBe(true)
  })

  it('leaves other keys, modifiers, repeats and IME composition alone', () => {
    expect(isNewPostShortcut(press({ key: 'm' }))).toBe(false)
    for (const modifier of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) {
      expect(isNewPostShortcut(press({ [modifier]: true }))).toBe(false)
    }
    expect(isNewPostShortcut(press({ repeat: true }))).toBe(false)
    expect(isNewPostShortcut(press({ isComposing: true }))).toBe(false)
  })

  it('never fires while typing', () => {
    document.body.innerHTML = `
      <input id="input" /><textarea id="area"></textarea><select id="select"></select>
      <div contenteditable="true"><span id="rich">text</span></div>`
    for (const id of ['input', 'area', 'select', 'rich']) {
      expect(isNewPostShortcut(press({}, document.getElementById(id)!))).toBe(
        false
      )
    }
  })

  it('fires on inputs nothing is typed into', () => {
    document.body.innerHTML = `
      <input id="check" type="checkbox" /><input id="radio" type="radio" />
      <input id="range" type="range" /><input id="submit" type="submit" />
      <input id="search" type="search" />`
    for (const id of ['check', 'radio', 'range', 'submit']) {
      expect(isNewPostShortcut(press({}, document.getElementById(id)!))).toBe(
        true
      )
    }
    expect(
      isNewPostShortcut(press({}, document.getElementById('search')!))
    ).toBe(false)
  })

  it('stays out of the way of an open dialog or menu', () => {
    for (const role of ['dialog', 'alertdialog', 'menu', 'listbox']) {
      document.body.innerHTML = `<div role="${role}"></div>`
      expect(isNewPostShortcut(press())).toBe(false)
    }
  })

  it('does not take a key another handler already used', () => {
    const event = press()
    event.preventDefault = () => {}
    Object.defineProperty(event, 'defaultPrevented', { value: true })
    expect(isNewPostShortcut(event)).toBe(false)
  })
})
