// A small in-process map of keys to an expiry time (epoch ms), capped so a
// stream of distinct senders cannot grow it without bound: when full, the
// oldest entry goes. It only ever saves work; losing it (a restart, another
// instance) costs a repeated check, never a wrong follow change.
export class ExpiringKeys {
  private readonly entries = new Map<string, number>()

  constructor(private readonly maxEntries: number) {}

  has(key: string, now: number): boolean {
    const until = this.entries.get(key)
    if (until === undefined) return false
    if (until > now) return true
    this.entries.delete(key)
    return false
  }

  set(key: string, until: number): void {
    this.entries.delete(key)
    if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value
      if (oldest !== undefined) this.entries.delete(oldest)
    }
    this.entries.set(key, until)
  }

  delete(key: string): void {
    this.entries.delete(key)
  }

  clear(): void {
    this.entries.clear()
  }
}
