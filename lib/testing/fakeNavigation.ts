interface FakeEntry {
  key: string
  url: string
}

/**
 * The parts of the browser's Navigation API the lists' Back support reads,
 * which jsdom does not have. Each move fires the events in the browser's
 * order, with the page still as it was, so a test unmounts the old page after
 * the call and renders the new one, as the router does.
 */
export class FakeNavigation extends EventTarget {
  private entries: FakeEntry[]
  private index = 0
  private lastKey = 0

  constructor(url: string) {
    super()
    this.entries = [this.createEntry(url)]
    window.history.replaceState(null, '', url)
  }

  get currentEntry() {
    return this.entries[this.index]
  }

  private createEntry(url: string): FakeEntry {
    this.lastKey += 1
    return { key: `entry-${this.lastKey}`, url }
  }

  private changeEntry(navigationType: 'push' | 'traverse', move: () => void) {
    const from = this.currentEntry
    move()
    window.history.replaceState(null, '', this.currentEntry.url)
    this.dispatchEvent(
      Object.assign(new Event('currententrychange'), { navigationType, from })
    )
  }

  /** A link. */
  push(url: string) {
    this.changeEntry('push', () => {
      this.entries = [
        ...this.entries.slice(0, this.index + 1),
        this.createEntry(url)
      ]
      this.index += 1
    })
  }

  /** Back is -1, Forward is 1. */
  go(delta: -1 | 1) {
    this.dispatchEvent(
      Object.assign(new Event('navigate'), { navigationType: 'traverse' })
    )
    this.changeEntry('traverse', () => {
      this.index += delta
    })
  }
}

/** Puts a fake on `window` with one entry; returns it. */
export const installFakeNavigation = (url: string): FakeNavigation => {
  const navigation = new FakeNavigation(url)
  Object.defineProperty(window, 'navigation', {
    configurable: true,
    value: navigation
  })
  return navigation
}

export const uninstallFakeNavigation = () => {
  Reflect.deleteProperty(window, 'navigation')
}
