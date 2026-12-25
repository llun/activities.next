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

  it('has loaded the snapshot when it resolves', async () => {
    await keepServedDomainsFresh(createDatabase())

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
