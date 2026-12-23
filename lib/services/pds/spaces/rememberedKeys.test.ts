import { PdsRememberedKeys, PdsSpaceLookupLimitError } from './rememberedKeys'

const allowed = { allowed: true } as never
const spent = { allowed: false, reportable: false } as never
const ownSpent = { allowed: false, reportable: true } as never
const MINUTE = 60_000

describe('PdsRememberedKeys', () => {
  it('drops the least recently used first', async () => {
    const keys = new PdsRememberedKeys<string>({ max: 3, refreshEveryMs: 0 })
    const read = vi.fn(async () => 'key')
    const resolve = (id: string) =>
      keys.resolve(id, {
        forceRefresh: false,
        spend: async () => allowed,
        check: async () => null,
        read
      })
    await resolve('used')
    for (let i = 0; i < 10; i++) {
      await resolve(`flood${i}`)
      await resolve('used')
    }
    expect(read).toHaveBeenCalledTimes(11)
    await resolve('flood0')
    expect(read).toHaveBeenCalledTimes(12)
  })

  describe('when a lookup is refused', () => {
    const keys = new PdsRememberedKeys<string>({ max: 3, refreshEveryMs: 0 })
    let limit: typeof allowed
    let read: () => Promise<string | null>
    const resolve = (id = 'id', forceRefresh = false) =>
      keys.resolve(id, {
        forceRefresh,
        spend: async () => limit,
        check: async () => null,
        read
      })
    const tooMany = { statusCode: 429 }

    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 })
      keys.clear()
      limit = allowed
      read = async () => 'old'
      await resolve()
      vi.setSystemTime(Date.now() + 11 * MINUTE)
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    it('goes on with the last key, but not for a caller that spent its own', async () => {
      limit = ownSpent
      await expect(resolve()).rejects.toMatchObject(tooMany)
      limit = spent
      expect(await resolve()).toBe('old')
      // The key was replaced: the first caller that can read it does.
      limit = allowed
      read = async () => 'new'
      expect(await resolve()).toBe('new')
    })

    it('does the same when it is the second host asked that has none left', async () => {
      const refuse = (refusal: typeof allowed) => async () => {
        throw new PdsSpaceLookupLimitError(refusal)
      }
      read = refuse(ownSpent)
      await expect(resolve()).rejects.toMatchObject(tooMany)
      read = refuse(spent)
      expect(await resolve()).toBe('old')
      // One never read is not taken for missing: it is read as soon as it can be.
      await expect(resolve('other')).rejects.toMatchObject(tooMany)
      read = async () => 'key'
      expect(await resolve('other')).toBe('key')
    })
  })

  it('answers a missing key and one it never heard of alike once no lookup is left', async () => {
    const keys = new PdsRememberedKeys<string>({ max: 3, refreshEveryMs: 0 })
    const resolve = (id: string, limit: typeof allowed) =>
      keys.resolve(id, {
        forceRefresh: false,
        spend: async () => limit,
        check: async () => (limit === spent ? spent : null),
        read: async () => null
      })
    expect(await resolve('missing', allowed)).toBeNull()
    expect(await resolve('missing', allowed)).toBeNull()
    for (const id of ['missing', 'unheard']) {
      await expect(resolve(id, spent)).rejects.toMatchObject({
        statusCode: 429
      })
    }
  })
})
