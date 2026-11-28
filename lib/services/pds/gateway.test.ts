import { timingSafeEqual } from 'node:crypto'

import {
  PDS_GATEWAY_CLIENT_IP_HEADER,
  PDS_GATEWAY_PROOF_HEADER,
  getPdsGatewayClientIp,
  hasValidPdsGatewayProof
} from './gateway'

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>()
  return { ...actual, timingSafeEqual: vi.fn(actual.timingSafeEqual) }
})

const SECRET = 'test-gateway-secret-0123456789abcdef'

describe('PDS gateway proof', () => {
  const originalSecret = process.env.ACTIVITIES_PDS_GATEWAY_SECRET

  beforeEach(() => {
    process.env.ACTIVITIES_PDS_GATEWAY_SECRET = SECRET
    vi.mocked(timingSafeEqual).mockClear()
  })

  afterAll(() => {
    if (originalSecret === undefined) {
      delete process.env.ACTIVITIES_PDS_GATEWAY_SECRET
    } else {
      process.env.ACTIVITIES_PDS_GATEWAY_SECRET = originalSecret
    }
  })

  it('accepts the configured secret from a Headers object or a plain record', () => {
    expect(
      hasValidPdsGatewayProof(
        new Headers({ [PDS_GATEWAY_PROOF_HEADER]: SECRET })
      )
    ).toBe(true)
    expect(hasValidPdsGatewayProof({ 'X-Activity-Next-Gateway': SECRET })).toBe(
      true
    )
  })

  it('refuses a wrong or missing proof', () => {
    expect(
      hasValidPdsGatewayProof({ [PDS_GATEWAY_PROOF_HEADER]: `${SECRET}x` })
    ).toBe(false)
    expect(hasValidPdsGatewayProof({ [PDS_GATEWAY_PROOF_HEADER]: '' })).toBe(
      false
    )
    expect(hasValidPdsGatewayProof({})).toBe(false)
    expect(hasValidPdsGatewayProof(null)).toBe(false)
  })

  it('refuses every proof while no valid secret is configured', () => {
    delete process.env.ACTIVITIES_PDS_GATEWAY_SECRET
    expect(hasValidPdsGatewayProof({ [PDS_GATEWAY_PROOF_HEADER]: '' })).toBe(
      false
    )
    process.env.ACTIVITIES_PDS_GATEWAY_SECRET = 'too-short'
    expect(
      hasValidPdsGatewayProof({ [PDS_GATEWAY_PROOF_HEADER]: 'too-short' })
    ).toBe(false)
  })

  it('compares fixed-length SHA-256 digests with timingSafeEqual, whatever the proof length', () => {
    for (const proof of ['x', SECRET, 'y'.repeat(500)]) {
      expect(() =>
        hasValidPdsGatewayProof({ [PDS_GATEWAY_PROOF_HEADER]: proof })
      ).not.toThrow()
    }
    const calls = vi.mocked(timingSafeEqual).mock.calls
    expect(calls).toHaveLength(3)
    for (const [a, b] of calls) {
      expect((a as Buffer).length).toBe(32)
      expect((b as Buffer).length).toBe(32)
    }
  })

  describe('getPdsGatewayClientIp', () => {
    it('returns an IPv4 or IPv6 literal only with a valid proof', () => {
      expect(
        getPdsGatewayClientIp({
          [PDS_GATEWAY_PROOF_HEADER]: SECRET,
          [PDS_GATEWAY_CLIENT_IP_HEADER]: ' 203.0.113.7 '
        })
      ).toBe('203.0.113.7')
      expect(
        getPdsGatewayClientIp({
          [PDS_GATEWAY_PROOF_HEADER]: SECRET,
          [PDS_GATEWAY_CLIENT_IP_HEADER]: '2001:db8::1'
        })
      ).toBe('2001:db8::1')
      expect(
        getPdsGatewayClientIp({
          [PDS_GATEWAY_PROOF_HEADER]: 'wrong',
          [PDS_GATEWAY_CLIENT_IP_HEADER]: '203.0.113.7'
        })
      ).toBeUndefined()
      expect(
        getPdsGatewayClientIp({ [PDS_GATEWAY_CLIENT_IP_HEADER]: '203.0.113.7' })
      ).toBeUndefined()
    })

    it('ignores anything but a single address literal', () => {
      for (const value of [
        '203.0.113.7, 198.51.100.1',
        '203.0.113.7:443',
        '[2001:db8::1]',
        'example.com',
        'unknown',
        ''
      ]) {
        expect(
          getPdsGatewayClientIp({
            [PDS_GATEWAY_PROOF_HEADER]: SECRET,
            [PDS_GATEWAY_CLIENT_IP_HEADER]: value
          })
        ).toBeUndefined()
      }
    })
  })
})
