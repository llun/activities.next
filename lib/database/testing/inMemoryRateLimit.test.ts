import { createInMemoryRateLimitDatabase } from './inMemoryRateLimit'

describe('createInMemoryRateLimitDatabase', () => {
  it('spends a cost of several hits at once, as the real counter does', async () => {
    const database = createInMemoryRateLimitDatabase()
    const spend = (cost: number, now = 1_000) =>
      database.consumeRateLimit({
        key: 'app:test:cost',
        keyPrefix: 'app:',
        limit: 10,
        windowMs: 1_000,
        cost,
        now
      })
    expect(await spend(4)).toMatchObject({ allowed: true })
    expect(await spend(6)).toMatchObject({ allowed: true })
    expect(await spend(1)).toMatchObject({ allowed: false })
    expect(await spend(11, 2_001)).toMatchObject({ allowed: false })
    expect(await spend(10, 3_002)).toMatchObject({ allowed: true })
  })
})
