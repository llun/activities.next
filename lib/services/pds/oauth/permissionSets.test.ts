import { Secp256k1Keypair } from '@atproto/crypto'
import {
  MemoryBlockstore,
  Repo,
  WriteOpAction,
  getRecords
} from '@atproto/repo'

import { blueskyFetch } from '@/lib/services/bluesky/fetch'
import { safeImageFetch } from '@/lib/utils/safeImageDownload'

import {
  PdsPermissionSetError,
  PdsSpaceTypeError,
  resetPdsPermissionSetCacheForTests,
  resolvePdsPermissionSet,
  resolvePdsSpaceType
} from './permissionSets'

const dns = vi.hoisted(() => ({ resolveTxt: vi.fn() }))
vi.mock('node:dns/promises', () => ({
  Resolver: class {
    resolveTxt = dns.resolveTxt
  }
}))
const did = vi.hoisted(() => ({ resolve: vi.fn(), options: [] as unknown[] }))
vi.mock('@atproto-labs/did-resolver', () => ({
  DidResolverCommon: class {
    resolve = did.resolve
    constructor(options: unknown) {
      did.options.push(options)
    }
  }
}))
vi.mock('@/lib/utils/safeImageDownload', () => ({ safeImageFetch: vi.fn() }))

const NSID = 'app.example.authBasic'
const AUTHORITY_DID = 'did:plc:abcdefghijklmnopqrstuvwx'
const PDS = 'https://pds.example.net'

const permissionSet = {
  type: 'permission-set',
  title: 'Basic access',
  permissions: [
    {
      type: 'permission',
      resource: 'repo',
      collection: ['app.example.post']
    }
  ]
}

// A repo holding the lexicon record, and the proof CAR sync.getRecord serves.
const proofFor = async (
  keypair: Secp256k1Keypair,
  record: Record<string, unknown>
): Promise<Uint8Array> => {
  const storage = new MemoryBlockstore()
  const repo = await Repo.create(storage, AUTHORITY_DID, keypair, [
    {
      action: WriteOpAction.Create,
      collection: 'com.atproto.lexicon.schema',
      rkey: NSID,
      record
    } as never
  ])
  const chunks: Uint8Array[] = []
  for await (const chunk of getRecords(storage, repo.cid, [
    { collection: 'com.atproto.lexicon.schema', rkey: NSID }
  ])) {
    chunks.push(chunk)
  }
  return new Uint8Array(Buffer.concat(chunks))
}

const lexicon = (main: unknown = permissionSet, id = NSID) => ({
  $type: 'com.atproto.lexicon.schema',
  lexicon: 1,
  id,
  defs: { main }
})

describe('resolvePdsPermissionSet', () => {
  let signer: Secp256k1Keypair

  beforeEach(async () => {
    vi.resetAllMocks()
    resetPdsPermissionSetCacheForTests()
    signer = await Secp256k1Keypair.create()
    dns.resolveTxt.mockResolvedValue([[`did=${AUTHORITY_DID}`]])
    did.resolve.mockResolvedValue({
      id: AUTHORITY_DID,
      verificationMethod: [
        {
          id: `${AUTHORITY_DID}#atproto`,
          type: 'Multikey',
          controller: AUTHORITY_DID,
          publicKeyMultibase: signer.did().replace('did:key:', '')
        }
      ],
      service: [
        {
          id: '#atproto_pds',
          type: 'AtprotoPersonalDataServer',
          serviceEndpoint: PDS
        }
      ]
    })
  })

  const serve = async (bytes: Uint8Array) =>
    vi.mocked(safeImageFetch).mockResolvedValue(
      new Response(Buffer.from(bytes), {
        status: 200,
        headers: { 'content-type': 'application/vnd.ipld.car' }
      })
    )

  it('loads a set from its authority, verified against the signed commit', async () => {
    await serve(await proofFor(signer, lexicon()))
    await expect(resolvePdsPermissionSet(NSID)).resolves.toMatchObject({
      type: 'permission-set',
      title: 'Basic access'
    })
    expect(dns.resolveTxt).toHaveBeenCalledWith('_lexicon.example.app')
    // The DID document comes through the outbound guards, never plain HTTP.
    expect(did.options.at(-1)).toMatchObject({
      fetch: blueskyFetch,
      allowHttp: false
    })
    const url = new URL(vi.mocked(safeImageFetch).mock.calls[0][0])
    expect(url.origin).toBe(PDS)
    expect(url.pathname).toBe('/xrpc/com.atproto.sync.getRecord')
    expect(url.searchParams.get('rkey')).toBe(NSID)
  })

  it('refuses a record signed by another key', async () => {
    await serve(await proofFor(await Secp256k1Keypair.create(), lexicon()))
    await expect(resolvePdsPermissionSet(NSID)).rejects.toBeInstanceOf(
      PdsPermissionSetError
    )
  })

  it.each([
    ['no DID in DNS', () => dns.resolveTxt.mockResolvedValue([['v=spf1']])],
    [
      'two DIDs in DNS',
      () =>
        dns.resolveTxt.mockResolvedValue([
          [`did=${AUTHORITY_DID}`],
          ['did=did:plc:other']
        ])
    ]
  ])('refuses %s', async (_label, arrange) => {
    arrange()
    await serve(await proofFor(signer, lexicon()))
    await expect(resolvePdsPermissionSet(NSID)).rejects.toBeInstanceOf(
      PdsPermissionSetError
    )
    expect(safeImageFetch).not.toHaveBeenCalled()
  })

  it.each([
    ['a lexicon that is not a permission set', lexicon({ type: 'query' })],
    ['a lexicon for another NSID', lexicon(permissionSet, 'app.example.other')]
  ])('refuses %s', async (_label, record) => {
    await serve(await proofFor(signer, record))
    await expect(resolvePdsPermissionSet(NSID)).rejects.toBeInstanceOf(
      PdsPermissionSetError
    )
  })

  it('loads a space type with its title and collections, verified the same way', async () => {
    const space = {
      type: 'space',
      title: 'Bookmarks',
      collections: ['app.example.bookmark', 'app.example.tag']
    }
    await serve(await proofFor(signer, lexicon(space)))
    await expect(resolvePdsSpaceType(NSID)).resolves.toEqual(space)
    // The same lexicon is no permission set, and is read once.
    await expect(resolvePdsPermissionSet(NSID)).rejects.toBeInstanceOf(
      PdsPermissionSetError
    )
    expect(safeImageFetch).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a permission set', lexicon()],
    [
      'a space type whose collections are not NSIDs',
      lexicon({ type: 'space', collections: ['not an nsid'] })
    ],
    ['a space type with no collections list', lexicon({ type: 'space' })]
  ])('refuses %s as a space type', async (_label, record) => {
    await serve(await proofFor(signer, record))
    await expect(resolvePdsSpaceType(NSID)).rejects.toBeInstanceOf(
      PdsSpaceTypeError
    )
  })

  it('keeps a set for an hour and a failure for five minutes', async () => {
    await serve(await proofFor(signer, lexicon()))
    const now = Date.now()
    await resolvePdsPermissionSet(NSID, now)
    await resolvePdsPermissionSet(NSID, now + 59 * 60_000)
    expect(safeImageFetch).toHaveBeenCalledTimes(1)

    resetPdsPermissionSetCacheForTests()
    vi.mocked(safeImageFetch).mockResolvedValue(null)
    await expect(resolvePdsPermissionSet(NSID, now)).rejects.toThrow()
    await expect(
      resolvePdsPermissionSet(NSID, now + 4 * 60_000)
    ).rejects.toThrow()
    expect(safeImageFetch).toHaveBeenCalledTimes(2)
    await serve(await proofFor(signer, lexicon()))
    await expect(
      resolvePdsPermissionSet(NSID, now + 6 * 60_000)
    ).resolves.toMatchObject({ type: 'permission-set' })
  })
})
