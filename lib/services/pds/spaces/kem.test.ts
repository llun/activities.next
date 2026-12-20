import { P256Keypair, Secp256k1Keypair } from '@atproto/crypto'
import { decapsulate, encapsulate } from '@atproto/space'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import {
  createPdsKemKey,
  encryptPdsKemKey,
  encryptPdsSigningKey,
  loadPdsKemKey
} from '@/lib/services/pds/keys'
import { PDS_SIGNING_KEY_HKDF_INFO, decryptSecret } from '@/lib/utils/secretBox'

import { ensurePdsKemKey } from './kem'

const DID = 'did:plc:kemkemkemkemkemkemkemkem'

describe('PDS KEM key', () => {
  describe('envelope', () => {
    it('round-trips a P-256 key bound to its DID', async () => {
      const keypair = await createPdsKemKey()
      expect(keypair.did()).toMatch(/^did:key:zDn/)
      const envelope = await encryptPdsKemKey(keypair, DID)
      expect(envelope.startsWith('v1:')).toBe(true)

      const loaded = await loadPdsKemKey({ did: DID, kemKey: envelope })
      expect(loaded).toBeInstanceOf(P256Keypair)
      expect(loaded.did()).toBe(keypair.did())

      // The loaded key decapsulates what a syncer encapsulated to its did:key.
      const { keyShare, sharedSecret } = await encapsulate(
        keypair.did() as `did:key:${string}`
      )
      expect(Buffer.from(decapsulate(loaded, keyShare))).toEqual(
        Buffer.from(sharedSecret)
      )
    })

    it('fails for another DID, another label or another secret', async () => {
      const keypair = await createPdsKemKey()
      const envelope = await encryptPdsKemKey(keypair, DID)
      await expect(
        loadPdsKemKey({
          did: 'did:plc:someoneelsesomeoneelse',
          kemKey: envelope
        })
      ).rejects.toThrow()
      await expect(
        loadPdsKemKey(
          { did: DID, kemKey: envelope },
          { secretPhase: 'a-different-secret-phase' }
        )
      ).rejects.toThrow()
      // The signing-key label cannot open it, and a signing-key envelope is
      // not a KEM key.
      expect(() =>
        decryptSecret(envelope, { info: PDS_SIGNING_KEY_HKDF_INFO, aad: DID })
      ).toThrow()
      const signingEnvelope = await encryptPdsSigningKey(
        await Secp256k1Keypair.create({ exportable: true }),
        DID
      )
      await expect(
        loadPdsKemKey({ did: DID, kemKey: signingEnvelope })
      ).rejects.toThrow()
    })

    it('refuses an empty DID', async () => {
      const keypair = await createPdsKemKey()
      await expect(encryptPdsKemKey(keypair, '')).rejects.toThrow()
      await expect(
        loadPdsKemKey({ did: '', kemKey: 'v1:a:b:c' })
      ).rejects.toThrow()
    })
  })

  describe('ensurePdsKemKey', () => {
    const testDb = createTestDatabase()
    const { database } = testDb

    beforeAll(async () => {
      await testDb.prepare()
      await database.migrate()
    })

    afterAll(async () => {
      await database.destroy()
    })

    const createRepo = (did: string, actor: string) =>
      database.createPdsRepo({
        did,
        actorId: `https://kem.example/users/${actor}`,
        domain: 'kem.example',
        signingKey: 'v1:signing',
        signingKeyDid: 'did:key:zQ3shSigning'
      })

    it('creates the key once and returns the stored one after', async () => {
      await createRepo(DID, 'once')
      expect(await database.getPdsRepoKemKey({ did: DID })).toBeNull()

      const first = await ensurePdsKemKey(database, DID)
      const stored = await database.getPdsRepoKemKey({ did: DID })
      expect(stored?.kemKeyDid).toBe(first.did())
      expect(stored?.kemPublishedAt).toBeNull()
      // Stored encrypted, never as the raw key.
      expect(stored?.kemKey.startsWith('v1:')).toBe(true)

      const second = await ensurePdsKemKey(database, DID)
      expect(second.did()).toBe(first.did())
      expect((await database.getPdsRepoKemKey({ did: DID }))?.kemKey).toBe(
        stored?.kemKey
      )
    })

    it('stores one key when two calls race', async () => {
      const did = 'did:plc:kemracekemracekemracekem'
      await createRepo(did, 'race')
      const [a, b, c] = await Promise.all([
        ensurePdsKemKey(database, did),
        ensurePdsKemKey(database, did),
        ensurePdsKemKey(database, did)
      ])
      expect(new Set([a.did(), b.did(), c.did()]).size).toBe(1)
      expect((await database.getPdsRepoKemKey({ did }))?.kemKeyDid).toBe(
        a.did()
      )
    })

    it('never replaces a stored key', async () => {
      const did = 'did:plc:kemkeepkemkeepkemkeepkemk'
      await createRepo(did, 'keep')
      await expect(
        database.setPdsRepoKemKey({
          did,
          kemKey: 'first',
          kemKeyDid: 'did:key:first'
        })
      ).resolves.toBe(true)
      await expect(
        database.setPdsRepoKemKey({
          did,
          kemKey: 'second',
          kemKeyDid: 'did:key:second'
        })
      ).resolves.toBe(false)
      expect(await database.getPdsRepoKemKey({ did })).toMatchObject({
        kemKey: 'first',
        kemKeyDid: 'did:key:first'
      })
    })

    it('stores no key for a missing or deleted repo', async () => {
      await expect(
        ensurePdsKemKey(database, 'did:plc:missingmissingmissingmi')
      ).rejects.toThrow()
      const did = 'did:plc:kemdeletedkemdeletedkemd'
      await createRepo(did, 'deleted')
      await database.updatePdsRepoStatus({ did, status: 'deleted' })
      await expect(ensurePdsKemKey(database, did)).rejects.toThrow()
      expect(await database.getPdsRepoKemKey({ did })).toBeNull()
    })
  })
})
