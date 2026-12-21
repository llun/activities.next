import type { BlueskyPdsConfig } from '@/lib/config/blueskyPds'

import {
  RESERVED_HOSTED_HANDLE_LABELS,
  isReservedHostedHandle
} from './reservedHandles'

const entry = (domain: string, hostname: string, enabled: boolean) => ({
  domain,
  enabled,
  hostname,
  did: `did:web:${hostname}`,
  allowEmails: [],
  allowActors: [],
  relays: [],
  clientSignIn: false,
  oauth: false,

  spaces: { enabled: false, allowDids: [] }
})

const CONFIG: BlueskyPdsConfig = {
  'a.test': entry('a.test', 'pds.a.test', true),
  'b.test': entry('b.test', 'pds.b.test:8443', false)
}

describe('isReservedHostedHandle', () => {
  it('keeps the reference list', () => {
    for (const label of ['pds', 'admin', 'support', 'bsky', 'handle']) {
      expect(RESERVED_HOSTED_HANDLE_LABELS.has(label)).toBe(true)
    }
    // The reference's distinct names; a change to the copied list shows here.
    expect(RESERVED_HOSTED_HANDLE_LABELS.size).toBe(1029)
  })

  it('reserves a reserved label on every configured PDS hostname, enabled or not', () => {
    expect(isReservedHostedHandle('admin.pds.a.test', CONFIG)).toBe(true)
    expect(isReservedHostedHandle('admin.pds.b.test', CONFIG)).toBe(true)
  })

  it('compares case-insensitively', () => {
    expect(isReservedHostedHandle('Admin.PDS.A.test', CONFIG)).toBe(true)
  })

  it('does not reserve a deeper name, another domain or an unreserved label', () => {
    expect(isReservedHostedHandle('x.admin.pds.a.test', CONFIG)).toBe(false)
    expect(isReservedHostedHandle('admin.other.test', CONFIG)).toBe(false)
    expect(isReservedHostedHandle('admin.a.test', CONFIG)).toBe(false)
    expect(isReservedHostedHandle('pds.a.test', CONFIG)).toBe(false)
    expect(isReservedHostedHandle('alice.pds.a.test', CONFIG)).toBe(false)
  })
})
