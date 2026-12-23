import { P256Keypair, Secp256k1Keypair } from '@atproto/crypto'
import { encode as cborEncode } from '@atproto/lex-cbor'
import type { LexValue } from '@atproto/lex-data'

import { safeRemoteFetch } from '@/lib/utils/safeRemoteFetch'

import {
  PLC_DIRECTORY_MAX_AUDIT_BYTES,
  PLC_DIRECTORY_MAX_BODY_BYTES,
  PLC_DIRECTORY_TIMEOUT_MS,
  PlcDirectoryError,
  type PlcSignedOperation,
  cidForOperation,
  createGenesisOperation,
  createUpdateOperation,
  didForGenesisOperation,
  getLastPlcOperation,
  getPlcAuditLog,
  getPlcData,
  isPlcAuditLogValid,
  signPlcOperation,
  submitPlcOperation,
  verifyPlcOperationSignature
} from './plc'

vi.mock('@/lib/utils/safeRemoteFetch', () => ({
  safeRemoteFetch: vi.fn()
}))

const FIXED_PRIVATE_KEY = Buffer.from(
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  'hex'
)
const OTHER_PRIVATE_KEY = Buffer.from(
  'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
  'hex'
)

const DID = 'did:plc:abcdefghijklmnopqrstuvwx'
const DIRECTORY = 'https://plc.example.com'

const okResponse = (url: string, body = '', statusCode = 200) => ({
  body,
  bodyTruncated: false,
  headers: {},
  statusCode,
  url
})

const loadKeypair = (bytes: Buffer): Promise<Secp256k1Keypair> =>
  Secp256k1Keypair.import(bytes)

describe('PLC operations', () => {
  it('signs an operation and verifies it with the right key only', async () => {
    const keypair = await loadKeypair(FIXED_PRIVATE_KEY)
    const other = await loadKeypair(OTHER_PRIVATE_KEY)

    const signed = await signPlcOperation(
      {
        type: 'plc_operation',
        rotationKeys: [keypair.did()],
        verificationMethods: { atproto: keypair.did() },
        alsoKnownAs: ['at://alice.example.com'],
        services: {
          atproto_pds: {
            type: 'AtprotoPersonalDataServer',
            endpoint: 'https://pds.example.com'
          }
        },
        prev: null
      },
      keypair
    )

    expect(signed.sig).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(signed.sig).not.toContain('=')
    expect(await verifyPlcOperationSignature(signed, [keypair.did()])).toBe(
      true
    )
    expect(await verifyPlcOperationSignature(signed, [other.did()])).toBe(false)
    expect(
      await verifyPlcOperationSignature(signed, [other.did(), keypair.did()])
    ).toBe(true)
  })

  it('derives a deterministic did:plc of the documented shape from a genesis operation', async () => {
    const keypair = await loadKeypair(FIXED_PRIVATE_KEY)
    const params = {
      rotationKeys: [keypair.did()],
      signingKeyDid: 'did:key:zQ3shSigningKey',
      handle: 'alice.example.com',
      pdsEndpoint: 'https://pds.example.com',
      rotationKeypair: keypair
    }

    const first = await createGenesisOperation(params)
    const second = await createGenesisOperation(params)

    expect(first.did).toBe(second.did)
    expect(first.did).toMatch(/^did:plc:[a-z2-7]{24}$/)
    expect(first.did).toBe(await didForGenesisOperation(first.operation))
    expect(first.operation.prev).toBeNull()
    expect(first.operation.alsoKnownAs).toEqual(['at://alice.example.com'])
    expect(first.operation.verificationMethods).toEqual({
      atproto: 'did:key:zQ3shSigningKey'
    })
    expect(first.operation.services).toEqual({
      atproto_pds: {
        type: 'AtprotoPersonalDataServer',
        endpoint: 'https://pds.example.com'
      }
    })
  })

  it('refuses a genesis operation whose keypair is not a rotation key', async () => {
    const keypair = await loadKeypair(FIXED_PRIVATE_KEY)
    const other = await loadKeypair(OTHER_PRIVATE_KEY)

    await expect(
      createGenesisOperation({
        rotationKeys: [other.did()],
        signingKeyDid: 'did:key:zQ3shSigningKey',
        handle: 'alice.example.com',
        pdsEndpoint: 'https://pds.example.com',
        rotationKeypair: keypair
      })
    ).rejects.toThrow('rotation key')
  })

  it('chains an update to the previous operation CID and keeps the other fields', async () => {
    const keypair = await loadKeypair(FIXED_PRIVATE_KEY)
    const genesis = await createGenesisOperation({
      rotationKeys: [keypair.did()],
      signingKeyDid: 'did:key:zQ3shSigningKey',
      handle: 'alice.example.com',
      pdsEndpoint: 'https://pds.example.com',
      rotationKeypair: keypair
    })
    const genesisCid = await cidForOperation(genesis.operation)
    expect(genesisCid).toMatch(/^bafyrei/)

    const update = await createUpdateOperation({
      previous: genesis.operation,
      previousCid: genesisCid,
      changes: { alsoKnownAs: ['at://bob.example.com'] },
      rotationKeypair: keypair
    })

    expect(update.prev).toBe(genesisCid)
    expect(update.alsoKnownAs).toEqual(['at://bob.example.com'])
    expect(update.rotationKeys).toEqual(genesis.operation.rotationKeys)
    expect(update.verificationMethods).toEqual(
      genesis.operation.verificationMethods
    )
    expect(update.services).toEqual(genesis.operation.services)
    expect(
      await verifyPlcOperationSignature(update, genesis.operation.rotationKeys)
    ).toBe(true)

    // A malformed signature or key is not verified, and hides no good one.
    // The same signature in another spelling is refused too, as the directory
    // does: padded, with a newline, or with a bit set that decoding drops.
    const unusedBit = String.fromCharCode(update.sig.charCodeAt(85) + 1)
    for (const sig of [
      '',
      'AAAA',
      '!!!!',
      'A'.repeat(86),
      `${update.sig}==`,
      `${update.sig}\n`,
      update.sig.slice(0, 85) + unusedBit
    ]) {
      expect(
        await verifyPlcOperationSignature({ ...update, sig }, [keypair.did()])
      ).toBe(false)
    }
    expect(
      await verifyPlcOperationSignature(update, ['did:key:zNo', keypair.did()])
    ).toBe(true)

    // The update's own CID is what the next operation would chain to.
    const updateCid = await cidForOperation(update)
    expect(updateCid).not.toBe(genesisCid)
  })

  it('never drops or changes a published atproto_kem unless told to replace it', async () => {
    const rotationKeypair = await loadKeypair(FIXED_PRIVATE_KEY)
    const kem = (await P256Keypair.create()).did()
    const other = (await P256Keypair.create()).did()
    const atproto = 'did:key:zQ3shSigningKey'
    const { operation } = await createGenesisOperation({
      rotationKeys: [rotationKeypair.did()],
      signingKeyDid: atproto,
      handle: 'alice.example.com',
      pdsEndpoint: 'https://pds.example.com',
      rotationKeypair
    })
    const previous = {
      ...operation,
      verificationMethods: { atproto, atproto_kem: kem }
    }
    const update = (
      changes: Parameters<typeof createUpdateOperation>[0]['changes'],
      replaceKemKey?: boolean
    ) =>
      createUpdateOperation({
        previous,
        previousCid: 'bafyreiprevious',
        changes,
        replaceKemKey,
        rotationKeypair
      })

    for (const verificationMethods of [
      { atproto },
      { atproto, atproto_kem: other }
    ] as Record<string, string>[]) {
      await expect(update({ verificationMethods })).rejects.toMatchObject({
        code: 'SpacesKeyKept'
      })
      expect(
        (await update({ verificationMethods }, true)).verificationMethods
      ).toEqual(verificationMethods)
    }
    expect((await update({ alsoKnownAs: [] })).verificationMethods).toEqual({
      atproto,
      atproto_kem: kem
    })
  })
})

describe('a PLC audit log', () => {
  type Entry = Parameters<typeof isPlcAuditLogValid>[1][number]
  const entry = async (operation: object, nullified = false) => ({
    cid: await cidForOperation(operation as PlcSignedOperation),
    nullified,
    createdAt: '2026-01-02T03:04:05.000Z',
    operation: operation as Record<string, unknown>
  })
  const sign = async (unsigned: object, keypair: Secp256k1Keypair) => ({
    ...unsigned,
    sig: Buffer.from(
      await keypair.sign(cborEncode(unsigned as LexValue))
    ).toString('base64url')
  })

  // Genesis, an update the owner undid and the one that replaced it.
  const setup = async () => {
    const server = await loadKeypair(FIXED_PRIVATE_KEY)
    const owner = await loadKeypair(OTHER_PRIVATE_KEY)
    const { did, operation } = await createGenesisOperation({
      rotationKeys: [owner.did(), server.did()],
      signingKeyDid: 'did:key:zQ3shSigningKey',
      handle: 'alice.example.com',
      pdsEndpoint: 'https://pds.example.com',
      rotationKeypair: server
    })
    const genesis = await entry(operation)
    const update = (alias: string, rotationKeypair: Secp256k1Keypair) =>
      createUpdateOperation({
        previous: operation,
        previousCid: genesis.cid,
        changes: { alsoKnownAs: [alias], rotationKeys: [server.did()] },
        rotationKeypair
      })
    const undone = await entry(
      await update('at://undone.example', server),
      true
    )
    const current = await entry(await update('at://bob.example', owner))
    return { did, server, owner, genesis, undone, current }
  }

  it('proves itself, undone entries aside', async () => {
    const { did, genesis, undone, current } = await setup()
    expect(await isPlcAuditLogValid(did, [genesis])).toBe(true)
    expect(await isPlcAuditLogValid(did, [genesis, undone, current])).toBe(true)
  })

  it('starts at a legacy create operation too', async () => {
    const signing = await loadKeypair(FIXED_PRIVATE_KEY)
    const recovery = await loadKeypair(OTHER_PRIVATE_KEY)
    const create = await sign(
      {
        type: 'create',
        signingKey: signing.did(),
        recoveryKey: recovery.did(),
        handle: 'alice.example.com',
        service: 'https://pds.example.com',
        prev: null
      },
      signing
    )
    const did = await didForGenesisOperation(
      create as unknown as PlcSignedOperation
    )
    const genesis = await entry(create)
    const next = async (keypair: Secp256k1Keypair) =>
      entry(
        await signPlcOperation(
          {
            type: 'plc_operation',
            rotationKeys: [recovery.did()],
            verificationMethods: {},
            alsoKnownAs: [],
            services: {},
            prev: genesis.cid
          },
          keypair
        )
      )

    for (const keypair of [signing, recovery]) {
      expect(
        await isPlcAuditLogValid(did, [genesis, await next(keypair)])
      ).toBe(true)
    }
    const stranger = await Secp256k1Keypair.create()
    expect(await isPlcAuditLogValid(did, [genesis, await next(stranger)])).toBe(
      false
    )
  })

  type Log = Awaited<ReturnType<typeof setup>>
  it.each<[string, (log: Log) => Promise<Entry[]> | Entry[]]>([
    ['is empty', () => []],
    ['has only undone entries', ({ undone }) => [undone]],
    [
      'starts at an operation the DID was not made from',
      async ({ server }) => [
        await entry(
          (
            await createGenesisOperation({
              rotationKeys: [server.did()],
              signingKeyDid: 'did:key:zQ3shOther',
              handle: 'other.example.com',
              pdsEndpoint: 'https://pds.example.com',
              rotationKeypair: server
            })
          ).operation
        )
      ]
    ],
    ['does not start at the genesis', ({ current }) => [current]],
    [
      'gives an entry another CID',
      ({ genesis, current, undone }) => [
        genesis,
        { ...current, cid: undone.cid }
      ]
    ],
    [
      'skips an operation',
      async ({ genesis, current, server }) => [
        genesis,
        current,
        await entry(
          await createUpdateOperation({
            previous: current.operation as PlcSignedOperation,
            previousCid: genesis.cid,
            changes: {},
            rotationKeypair: server
          })
        )
      ]
    ],
    [
      'has an operation signed by a key the one before it dropped',
      async ({ genesis, current, owner }) => [
        genesis,
        current,
        await entry(
          await createUpdateOperation({
            previous: current.operation as PlcSignedOperation,
            previousCid: current.cid,
            changes: {},
            rotationKeypair: owner
          })
        )
      ]
    ],
    [
      'has a padded signature',
      async ({ genesis, current }) => [
        genesis,
        await entry({
          ...current.operation,
          sig: `${current.operation.sig as string}==`
        })
      ]
    ],
    [
      'has a field its signature does not cover',
      async ({ genesis, current }) => [
        genesis,
        await entry({ ...current.operation, extra: true })
      ]
    ],
    [
      'ends in a tombstone',
      async ({ genesis, server }) => [
        genesis,
        await entry(
          await sign({ type: 'plc_tombstone', prev: genesis.cid }, server)
        )
      ]
    ],
    [
      'has an operation that cannot be encoded',
      ({ genesis, current }) => [
        genesis,
        { ...current, operation: { ...current.operation, extra: 1.5 } }
      ]
    ]
  ])('does not prove itself when it %s', async (_name, build) => {
    const log = await setup()
    expect(await isPlcAuditLogValid(log.did, await build(log))).toBe(false)
  })
})

describe('PLC directory client', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const signedOperation = async () => {
    const keypair = await loadKeypair(FIXED_PRIVATE_KEY)
    return signPlcOperation(
      {
        type: 'plc_operation',
        rotationKeys: [keypair.did()],
        verificationMethods: { atproto: keypair.did() },
        alsoKnownAs: ['at://alice.example.com'],
        services: {
          atproto_pds: {
            type: 'AtprotoPersonalDataServer',
            endpoint: 'https://pds.example.com'
          }
        },
        prev: null
      },
      keypair
    )
  }

  it('POSTs the operation as JSON to the directory DID URL', async () => {
    const operation = await signedOperation()
    vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
      okResponse(`${DIRECTORY}/${DID}`)
    )

    await submitPlcOperation(DID, operation, { directory: DIRECTORY })

    expect(safeRemoteFetch).toHaveBeenCalledTimes(1)
    expect(safeRemoteFetch).toHaveBeenCalledWith({
      url: `${DIRECTORY}/${DID}`,
      method: 'POST',
      maxRedirects: 0,
      maxBodyBytes: PLC_DIRECTORY_MAX_BODY_BYTES,
      reuseConnections: true,
      timeoutInMilliseconds: PLC_DIRECTORY_TIMEOUT_MS,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(operation)
    })
  })

  it('sends If-Match as a quoted CID', async () => {
    const operation = await signedOperation()
    vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
      okResponse(`${DIRECTORY}/${DID}`)
    )

    await submitPlcOperation(DID, operation, {
      directory: DIRECTORY,
      ifMatch: 'bafyreiprevious'
    })

    expect(vi.mocked(safeRemoteFetch).mock.calls[0][0].headers).toEqual({
      'content-type': 'application/json',
      'if-match': '"bafyreiprevious"'
    })
  })

  it('throws a typed error carrying the status and directory message, never the request body', async () => {
    const operation = await signedOperation()
    vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
      okResponse(
        `${DIRECTORY}/${DID}`,
        JSON.stringify({ error: 'Invalid signature' }),
        400
      )
    )

    const error = await submitPlcOperation(DID, operation, {
      directory: DIRECTORY
    }).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(PlcDirectoryError)
    const plcError = error as PlcDirectoryError
    expect(plcError.statusCode).toBe(400)
    expect(plcError.directoryMessage).toBe('Invalid signature')
    expect(plcError.message).toContain('Invalid signature')
    expect(plcError.message).not.toContain(operation.sig)
    expect(plcError.message).not.toContain('alice.example.com')
  })

  it('turns an unreachable directory into a PLC directory error', async () => {
    const operation = await signedOperation()
    vi.mocked(safeRemoteFetch).mockRejectedValueOnce(
      Object.assign(new Error('getaddrinfo ENOTFOUND plc.example.com'), {
        code: 'ENOTFOUND'
      })
    )

    const error = await submitPlcOperation(DID, operation, {
      directory: DIRECTORY
    }).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(PlcDirectoryError)
    expect((error as PlcDirectoryError).statusCode).toBe(0)
    expect((error as Error).cause).toBeInstanceOf(Error)
  })

  it('refuses a non-https directory without calling the network', async () => {
    const operation = await signedOperation()

    await expect(
      submitPlcOperation(DID, operation, {
        directory: 'http://plc.example.com'
      })
    ).rejects.toBeInstanceOf(PlcDirectoryError)
    await expect(
      submitPlcOperation(DID, operation, {
        directory: 'https://plc.example.com/path'
      })
    ).rejects.toBeInstanceOf(PlcDirectoryError)
    expect(safeRemoteFetch).not.toHaveBeenCalled()
  })

  it('fetches and parses the last operation', async () => {
    const operation = await signedOperation()
    vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
      okResponse(`${DIRECTORY}/${DID}/log/last`, JSON.stringify(operation))
    )

    await expect(
      getLastPlcOperation(DID, { directory: DIRECTORY })
    ).resolves.toEqual(operation)
    expect(safeRemoteFetch).toHaveBeenCalledWith({
      url: `${DIRECTORY}/${DID}/log/last`,
      method: 'GET',
      maxRedirects: 0,
      maxBodyBytes: PLC_DIRECTORY_MAX_BODY_BYTES,
      reuseConnections: true,
      timeoutInMilliseconds: PLC_DIRECTORY_TIMEOUT_MS
    })
  })

  it('fetches and parses the PLC data', async () => {
    const data = {
      did: DID,
      rotationKeys: ['did:key:zQ3shRotation'],
      verificationMethods: { atproto: 'did:key:zQ3shSigning' },
      alsoKnownAs: ['at://alice.example.com'],
      services: {
        atproto_pds: {
          type: 'AtprotoPersonalDataServer',
          endpoint: 'https://pds.example.com'
        }
      }
    }
    vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
      okResponse(`${DIRECTORY}/${DID}/data`, JSON.stringify(data))
    )

    await expect(getPlcData(DID, { directory: DIRECTORY })).resolves.toEqual(
      data
    )
  })

  it('rejects an invalid DID and an invalid operation response', async () => {
    await expect(
      getPlcData('did:web:example.com', { directory: DIRECTORY })
    ).rejects.toBeInstanceOf(PlcDirectoryError)

    vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
      okResponse(`${DIRECTORY}/${DID}/log/last`, JSON.stringify({ nope: true }))
    )
    await expect(
      getLastPlcOperation(DID, { directory: DIRECTORY })
    ).rejects.toBeInstanceOf(PlcDirectoryError)
  })

  describe('audit log', () => {
    const entry = async (overrides: object = {}) => ({
      did: DID,
      cid: 'bafyreientry',
      nullified: false,
      createdAt: '2026-01-02T03:04:05.000Z',
      operation: await signedOperation(),
      ...overrides
    })
    const answer = (body: unknown) =>
      vi
        .mocked(safeRemoteFetch)
        .mockResolvedValueOnce(
          okResponse(`${DIRECTORY}/${DID}/log/audit`, JSON.stringify(body))
        )

    it('reads every entry, nullified ones and other operation types included', async () => {
      const entries = [
        await entry(),
        await entry({ nullified: true, operation: { type: 'plc_tombstone' } })
      ]
      answer(entries)

      await expect(
        getPlcAuditLog(DID, { directory: DIRECTORY })
      ).resolves.toEqual(entries)
      expect(safeRemoteFetch).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          url: `${DIRECTORY}/${DID}/log/audit`,
          method: 'GET',
          maxBodyBytes: PLC_DIRECTORY_MAX_AUDIT_BYTES
        })
      )
    })

    it.each<[string, (valid: object) => unknown]>([
      ['no list', (valid) => ({ entries: [valid] })],
      [
        'an entry of another DID',
        (valid) => [{ ...valid, did: 'did:plc:zyxwvutsrqponmlkjihgfedc' }]
      ],
      ['no nullified flag', (valid) => [{ ...valid, nullified: undefined }]],
      ['no CID', (valid) => [{ ...valid, cid: 1 }]],
      ['no date', (valid) => [{ ...valid, createdAt: null }]],
      ['no operation', (valid) => [valid, { ...valid, operation: 'x' }]]
    ])('refuses %s', async (_name, build) => {
      answer(build(await entry()))
      await expect(
        getPlcAuditLog(DID, { directory: DIRECTORY })
      ).rejects.toBeInstanceOf(PlcDirectoryError)
    })
  })
})
