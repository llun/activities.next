import type { Database } from '@/lib/database/types'
import { createBlueskyIdentityResolver } from '@/lib/services/bluesky/identityResolver'
import { logger } from '@/lib/utils/logger'

import { resolvePdsSpaceAuthorityHandles } from './spaceAuthorities'

vi.mock('@/lib/services/bluesky/identityResolver', () => ({
  createBlueskyIdentityResolver: vi.fn()
}))

const ACCOUNT = 'did:plc:owner'
const HOSTED = 'did:plc:hosted'
const outside = (letter: string) => `did:plc:${letter.repeat(24)}`

describe('resolvePdsSpaceAuthorityHandles', () => {
  const resolve = vi.fn()
  const consumeRateLimit = vi.fn()
  const database = {
    getPdsRepo: async ({ did }: { did: string }) =>
      did === HOSTED
        ? {
            did,
            domain: 'social.example',
            handle: 'hosted.pds.social.example',
            status: 'active',
            plcOperation: null
          }
        : null,
    consumeRateLimit
  } as unknown as Database

  const handles = (...authorities: string[]) =>
    resolvePdsSpaceAuthorityHandles(database, { account: ACCOUNT, authorities })

  beforeEach(() => {
    resolve.mockReset()
    consumeRateLimit.mockReset().mockResolvedValue({ allowed: true })
    vi.mocked(createBlueskyIdentityResolver)
      .mockReset()
      .mockReturnValue({ resolve } as never)
  })

  it('answers an account hosted here from its row, with no lookup', async () => {
    expect(await handles(HOSTED)).toEqual({
      [HOSTED]: 'hosted.pds.social.example'
    })
    expect(resolve).not.toHaveBeenCalled()
    expect(consumeRateLimit).not.toHaveBeenCalled()
  })

  it('leaves out an authority whose handle is not verified or cannot be read', async () => {
    resolve.mockImplementation(async (did: string) => {
      if (did === outside('a')) return { did, handle: 'club.example' }
      if (did === outside('b')) return { did, handle: 'handle.invalid' }
      throw new Error('down')
    })
    expect(
      await handles(outside('a'), outside('b'), outside('c'), 'did:plc:short')
    ).toEqual({ [outside('a')]: 'club.example' })
    // A DID no directory is asked about costs nothing.
    expect(resolve).toHaveBeenCalledTimes(3)
    expect(consumeRateLimit).toHaveBeenCalledTimes(3)
    // A budget of the screen's own, not the one the account's calls spend.
    for (const [{ key }] of consumeRateLimit.mock.calls) {
      expect(key).toContain('pds-consent-lookup:')
    }
  })

  it('logs a code for one that could not be read, and not whose it was', async () => {
    const info = vi.spyOn(logger, 'info').mockReturnValue(undefined)
    try {
      resolve.mockRejectedValue(
        Object.assign(new Error(`${outside('a')} is down`), { code: 'EDOWN' })
      )
      expect(await handles(outside('a'))).toEqual({})
      expect(info.mock.calls).toEqual([
        [expect.objectContaining({ code: 'EDOWN' })]
      ])
      expect(JSON.stringify(info.mock.calls)).not.toContain(outside('a'))
    } finally {
      info.mockRestore()
    }
  })

  it('looks nothing up once the account has spent its lookups', async () => {
    consumeRateLimit.mockResolvedValue({ allowed: false })
    expect(await handles(outside('a'))).toEqual({})
    expect(resolve).not.toHaveBeenCalled()
  })

  it('gives up on a slow authority after four seconds', async () => {
    const deadline = new AbortController()
    const timeout = vi
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(deadline.signal)
    // Answers no abort either, like the DNS lookup of a handle.
    resolve.mockImplementation(() => {
      queueMicrotask(() => deadline.abort(new Error('too slow')))
      return new Promise(() => undefined)
    })
    try {
      await expect(handles(outside('a'))).resolves.toEqual({})
      expect(timeout).toHaveBeenCalledWith(4_000)
    } finally {
      timeout.mockRestore()
    }
  })
})
