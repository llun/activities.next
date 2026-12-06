import type { Database } from '@/lib/database/types'

import { consumeOAuthJti } from './jti'

const createDatabase = () => {
  const keys: string[] = []
  const spent = new Set<string>()
  const database = {
    consumeRateLimit: async ({ key }: { key: string }) => {
      keys.push(key)
      const allowed = !spent.has(key)
      spent.add(key)
      return {
        allowed,
        retryAfterSeconds: 0,
        limit: 1,
        remaining: 0,
        resetAt: 0,
        durationSeconds: 60
      }
    }
  } as unknown as Database
  return { database, keys }
}

describe('consumeOAuthJti', () => {
  it('spends a jti once per kind and scope', async () => {
    const { database } = createDatabase()
    const params = {
      kind: 'dpop',
      scope: 'jkt-1',
      jti: 'jti-1',
      windowMs: 60_000
    }
    await expect(consumeOAuthJti(database, params)).resolves.toBe(true)
    await expect(consumeOAuthJti(database, params)).resolves.toBe(false)
  })

  it('lets the same jti through under another scope', async () => {
    const { database } = createDatabase()
    const base = { kind: 'dpop', jti: 'jti-1', windowMs: 60_000 }
    await expect(
      consumeOAuthJti(database, { ...base, scope: 'jkt-1' })
    ).resolves.toBe(true)
    await expect(
      consumeOAuthJti(database, { ...base, scope: 'jkt-2' })
    ).resolves.toBe(true)
  })

  it('stores a digest, so a long jti cannot overflow the key', async () => {
    const { database, keys } = createDatabase()
    const jti = 'x'.repeat(4096)
    await expect(
      consumeOAuthJti(database, {
        kind: 'client-assertion',
        scope: 'https://app.example/client-metadata.json',
        jti,
        windowMs: 60_000
      })
    ).resolves.toBe(true)
    expect(keys[0]).not.toContain(jti)
  })
})
