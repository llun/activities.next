import type { Database } from '@/lib/database/types'
import {
  SERVED_DOMAIN_MAX_STALE_MS,
  isServedDomainSnapshotFresh,
  refreshServedDomains,
  resetServedDomainsForTests,
  startServedDomainRefresher
} from '@/lib/services/domains/servedDomainSnapshot'

import { keepServedDomainsFresh } from './servedDomains'

const createDatabase = () =>
  ({
    getActiveServedDomains: vi.fn().mockResolvedValue([])
  }) as unknown as Database

describe('keepServedDomainsFresh', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetServedDomainsForTests()
  })

  afterEach(() => {
    resetServedDomainsForTests()
    vi.useRealTimers()
  })

  // pds-server.js listens once this resolves, so it must wait for the load.
  it('resolves only once the snapshot has loaded', async () => {
    let finishLoad = (_rows: never[]): void => {}
    const load = new Promise<never[]>((resolve) => {
      finishLoad = resolve
    })
    const database = {
      getActiveServedDomains: vi.fn().mockReturnValue(load)
    } as unknown as Database
    const resolved = vi.fn()

    const pending = keepServedDomainsFresh(database).then(resolved)
    await vi.advanceTimersByTimeAsync(1)
    expect(resolved).not.toHaveBeenCalled()

    finishLoad([])
    await pending
    expect(isServedDomainSnapshotFresh()).toBe(true)
  })

  // What instrumentation.ts does under ACTIVITIES_MAINTENANCE_SCHEDULE=external
  // before the PDS server gets here: loaded, but with no timer.
  it('keeps the snapshot fresh without requests after a load with no timer', async () => {
    const database = createDatabase()
    startServedDomainRefresher(database, { interval: false })
    await refreshServedDomains(database)
    expect(isServedDomainSnapshotFresh()).toBe(true)

    await keepServedDomainsFresh(createDatabase())
    await vi.advanceTimersByTimeAsync(SERVED_DOMAIN_MAX_STALE_MS * 2)

    expect(isServedDomainSnapshotFresh()).toBe(true)
  })
})
