import { PdsRememberedKeys } from './rememberedKeys'

const allowed = { allowed: true } as never
const spent = { allowed: false } as never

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
