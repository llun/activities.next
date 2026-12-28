/**
 * @vitest-environment jsdom
 */
import { getPageShortcut } from './pageShortcut'

const press = (init: KeyboardEventInit = {}, target?: EventTarget) => {
  const event = new KeyboardEvent('keydown', { key: 'n', ...init })
  Object.defineProperty(event, 'target', { value: target ?? document.body })
  return event
}

const KEYS = [
  ['n', 'new-post'],
  ['j', 'next'],
  ['k', 'previous'],
  ['?', 'help']
] as const

describe('getPageShortcut', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it.each(KEYS)('takes a plain %s, either case', (key, shortcut) => {
    expect(getPageShortcut(press({ key }))).toBe(shortcut)
    expect(getPageShortcut(press({ key: key.toUpperCase() }))).toBe(shortcut)
  })

  it('takes ? with Shift, which most layouts need, and no other key', () => {
    expect(getPageShortcut(press({ key: '?', shiftKey: true }))).toBe('help')
    for (const key of ['n', 'j', 'k']) {
      expect(getPageShortcut(press({ key, shiftKey: true }))).toBeNull()
    }
  })

  it.each(KEYS)(
    'leaves %s with Ctrl, Cmd or Alt, or mid-IME composition, alone',
    (key) => {
      for (const modifier of ['altKey', 'ctrlKey', 'metaKey']) {
        expect(getPageShortcut(press({ key, [modifier]: true }))).toBeNull()
      }
      expect(getPageShortcut(press({ key, isComposing: true }))).toBeNull()
    }
  )

  it('leaves other keys alone, and a keydown with no key', () => {
    expect(getPageShortcut(press({ key: 'm' }))).toBeNull()
    const autofill = press()
    Object.defineProperty(autofill, 'key', { value: undefined })
    expect(getPageShortcut(autofill)).toBeNull()
  })

  it('repeats only j and k while held', () => {
    document.body.innerHTML =
      '<article data-post-row="1" data-enter-opens></article>'
    const row = document.querySelector('article')!
    expect(getPageShortcut(press({ key: 'j', repeat: true }))).toBe('next')
    expect(getPageShortcut(press({ key: 'k', repeat: true }))).toBe('previous')
    expect(getPageShortcut(press({ key: 'n', repeat: true }))).toBeNull()
    expect(getPageShortcut(press({ key: '?', repeat: true }))).toBeNull()
    expect(
      getPageShortcut(press({ key: 'Enter', repeat: true }, row))
    ).toBeNull()
  })

  it('takes Enter only on the post j or k moved to, itself in focus', () => {
    document.body.innerHTML = `
      <article data-post-row="1" data-enter-opens><a href="/a">A</a><button>B</button></article>
      <section data-post-row="2" tabindex="-1"></section>`
    const enter = (selector: string, init: KeyboardEventInit = {}) =>
      getPageShortcut(
        press({ key: 'Enter', ...init }, document.querySelector(selector)!)
      )
    expect(enter('article')).toBe('open')
    expect(enter('article', { ctrlKey: true })).toBeNull()
    expect(enter('article', { shiftKey: true })).toBeNull()
    expect(enter('a')).toBeNull()
    expect(enter('button')).toBeNull()
    expect(enter('body')).toBeNull()
    // Focused some other way: a click in its blank space, a landing scroll.
    expect(enter('section')).toBeNull()
  })

  it.each(KEYS)('never takes %s while typing', (key) => {
    document.body.innerHTML = `
      <input id="input" /><textarea id="area"></textarea><select id="select"></select>
      <button id="combobox" role="combobox"></button>
      <div contenteditable="true"><span id="rich">text</span></div>`
    for (const id of ['input', 'area', 'select', 'combobox', 'rich']) {
      expect(
        getPageShortcut(press({ key }, document.getElementById(id)!))
      ).toBeNull()
    }
  })

  it.each([
    'button',
    'checkbox',
    'color',
    'file',
    'image',
    'radio',
    'range',
    'reset',
    'submit'
  ])('works on a %s input, which nothing is typed into', (type) => {
    const input = document.createElement('input')
    input.type = type
    document.body.append(input)
    expect(getPageShortcut(press({}, input))).toBe('new-post')
  })

  it.each(['text', 'search', 'email', 'url', 'number', 'password'])(
    'never works in a %s input',
    (type) => {
      const input = document.createElement('input')
      input.type = type
      document.body.append(input)
      expect(getPageShortcut(press({}, input))).toBeNull()
    }
  )

  it.each(KEYS)(
    'keeps %s out of the way of an open dialog, menu or photo viewer',
    (key) => {
      for (const role of ['dialog', 'alertdialog', 'menu', 'listbox']) {
        document.body.innerHTML = `<div role="${role}"></div>`
        expect(getPageShortcut(press({ key }))).toBeNull()
      }
    }
  )

  it('does not take a key another handler already used', () => {
    const event = press()
    Object.defineProperty(event, 'defaultPrevented', { value: true })
    expect(getPageShortcut(event)).toBeNull()
  })
})
