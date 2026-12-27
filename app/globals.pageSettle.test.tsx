/**
 * @vitest-environment jsdom
 */
import { cleanup, render } from '@testing-library/react'
import fs from 'fs'
import path from 'path'
import { FC } from 'react'

import { MobileNavigationProvider } from '@/lib/components/layout/mobile-navigation-context'

// Which elements dim while a page settles in, read from the selectors in
// app/globals.css (see **Motion** in docs/architecture.md).
const css = fs
  .readFileSync(path.join(process.cwd(), 'app/globals.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
const selectorOf = (declaration: string) => {
  const rule = css.slice(0, css.indexOf(declaration)).trimEnd().slice(0, -1)
  return rule.slice(rule.lastIndexOf('}') + 1).trim()
}
const DIMS = selectorOf('opacity: var(--page-settle);')
const INHERITS = selectorOf('--page-settle: inherit;')
const STOPS = selectorOf('--page-settle: 1;')

const dimmed = (html: string) => {
  const page = document.createElement('div')
  page.innerHTML = html
  return [...page.querySelectorAll(DIMS)].map((element) => element.id)
}

const loadingScreens = import.meta.glob<{ default: FC }>('./**/loading.tsx', {
  eager: true
})

describe('Page settle', () => {
  afterEach(cleanup)

  it('dims the whole of a page without chrome of its own', () => {
    expect(
      dimmed(
        '<div data-page-slot="whole"><div id="page"><p id="text"></p></div></div>'
      )
    ).toEqual(['page'])
    // A post's page: the phone bar, then the page, side by side.
    expect(
      dimmed(
        '<div data-page-slot><div id="bar" data-page-chrome></div><div id="page"><p id="text"></p></div></div>'
      )
    ).toEqual(['page'])
  })

  it('dims what follows the chrome of a page that has some', () => {
    const page = `<div data-page-slot>
      <div id="offline-strip"></div>
      <div id="page">
        <button id="to-top"></button>
        <div id="header" data-page-chrome></div>
        <div id="composer"><p id="text"></p></div>
        <div id="waiting" aria-busy="true"></div>
        <div id="searching" role="status"></div>
        <div id="feed"></div>
      </div>
    </div>`
    expect(dimmed(page)).toEqual(['composer', 'feed'])
    // They read the root's clock, which a later arrival finds finished.
    const slot = document.createElement('div')
    slot.innerHTML = page
    expect(slot.querySelector('#composer')?.matches(INHERITS)).toBe(true)
    expect(slot.querySelector('#feed')?.matches(INHERITS)).toBe(true)
    expect(slot.querySelector('#page')?.matches(INHERITS)).toBe(false)
  })

  it('leaves a section menu and its wrapper to the page inside them', () => {
    expect(
      dimmed(`<div data-page-slot>
        <div id="header" data-page-chrome></div>
        <div id="section" data-page-slot>
          <nav id="menu" data-page-chrome></nav>
          <div id="column" data-page-slot="whole"><div id="page"></div></div>
        </div>
      </div>`)
    ).toEqual(['page'])
  })

  it('leaves a loading screen alone', () => {
    expect(
      dimmed(`<div data-page-slot>
        <div id="loading" aria-busy="true">
          <div id="header" data-page-chrome></div>
          <div id="bars"></div>
        </div>
      </div>`)
    ).toEqual([])
    expect(
      dimmed(
        '<div data-page-slot="whole"><div id="loading" aria-busy="true"></div></div>'
      )
    ).toEqual([])
  })

  it('runs one clock, on the page, and only where motion is welcome', () => {
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: no-preference\) \{\s*:where\(\[data-page-slot\] > \*\) \{\s*animation: page-settle var\(--motion-page\) ease-out;/
    )
    expect(css).toMatch(
      /@keyframes page-settle \{\s*from \{\s*--page-settle: 0\.35;\s*\}\s*\}/
    )
  })

  // Safari never restyles what reads a property registered with `inherits:
  // false` through `inherit`: the page stayed dimmed. jsdom runs no animation,
  // so check a change here in WebKit, reading the computed opacity (taking a
  // screenshot first hides the bug).
  it('hands the clock down by inheritance, and no further than the content', () => {
    expect(css).toMatch(
      /@property --page-settle \{\s*syntax: '<number>';\s*inherits: true;\s*initial-value: 1;/
    )
    // One rule of each, neither with any weight, so the later one wins on the
    // content itself.
    expect(css.match(/--page-settle: (?:1|inherit);/g)).toEqual([
      '--page-settle: 1;',
      '--page-settle: inherit;'
    ])
    for (const selector of [STOPS, INHERITS]) {
      expect(selector).toMatch(/^:where\([^]*\)$/)
    }
    const slot = document.createElement('div')
    slot.innerHTML = `<div data-page-slot>
      <div id="page">
        <div id="header" data-page-chrome><h1 id="title"></h1></div>
        <div id="feed"><article id="post"><p id="text"></p></article></div>
      </div>
    </div>
    <div data-page-slot="whole"><div id="whole"><p id="part"></p></div></div>`
    const running = [...slot.querySelectorAll('[id]')]
      .filter((element) => element.matches(INHERITS) || !element.matches(STOPS))
      .map((element) => element.id)
    // What is left over (`title`, `text`) inherits 1 from a stopped parent.
    expect(running).toEqual(['page', 'title', 'feed', 'text', 'whole'])
  })

  // `''` where a page brings its own chrome, `whole` where it has none.
  it.each([
    ['app/(timeline)/layout.tsx', ['']],
    ['app/(timeline)/PublicShell.tsx', ['whole']],
    ['app/(timeline)/PausedAccount.tsx', ['']],
    ['app/(timeline)/not-found.tsx', ['whole']],
    ['app/(timeline)/(policies)/layout.tsx', ['whole']],
    ['app/(timeline)/fitness/layout.tsx', ['', 'whole']],
    ['app/(timeline)/fitness/connections/layout.tsx', ['whole', 'whole']],
    ['app/(timeline)/gallery/layout.tsx', ['', 'whole']],
    ['lib/components/section-nav.tsx', ['whole']],
    ['lib/components/offline/OfflineAppShell.tsx', ['']]
  ])('marks where %s puts a page', (file, slots) => {
    const source = fs.readFileSync(path.join(process.cwd(), file), 'utf8')
    expect(
      [...source.matchAll(/data-page-slot="(\w*)"/g)].map(([, slot]) => slot)
    ).toEqual(slots)
  })

  // A key on the root would settle the page in again on every filter.
  it.each([
    ['app/(timeline)/(home)/page.tsx', 'MainPageTimeline'],
    ['app/(timeline)/gallery/media/page.tsx', 'GalleryAllMediaView'],
    ['app/(timeline)/settings/notifications/page.tsx', 'NotificationSettings'],
    ['lib/components/offline/OfflineAppShell.tsx', 'MainPageTimeline']
  ])('keeps the key of %s below the root', (file, view) => {
    const source = fs.readFileSync(path.join(process.cwd(), file), 'utf8')
    expect(source).toMatch(
      new RegExp(`<div(?: className="space-y-6")?>\\s*<${view}\\s[^>]*key=`)
    )
  })

  it.each([
    ['lib/components/page-header.tsx', 1],
    ['lib/components/layout/mobile-compact-header.tsx', 1],
    ['lib/components/layout/mobile-navigation-trigger.tsx', 1],
    ['lib/components/section-nav-dropdown.tsx', 2],
    ['lib/components/connection/ConnectionStatus.tsx', 1]
  ])('marks the chrome drawn by %s', (file, count) => {
    const source = fs.readFileSync(path.join(process.cwd(), file), 'utf8')
    expect(source.match(/data-page-chrome=/g)).toHaveLength(count)
  })

  it('finds every loading screen', () => {
    expect(Object.keys(loadingScreens).length).toBeGreaterThan(70)
  })

  it.each(Object.entries(loadingScreens))(
    'dims nothing of the loading screen %s',
    (_, { default: Loading }) => {
      const { container } = render(
        <MobileNavigationProvider>
          <Loading />
        </MobileNavigationProvider>
      )
      container.setAttribute('data-page-slot', 'whole')
      expect(container.childElementCount).toBeGreaterThan(0)
      expect(
        [...document.querySelectorAll(DIMS)].map((element) => element.outerHTML)
      ).toEqual([])
    }
  )
})
