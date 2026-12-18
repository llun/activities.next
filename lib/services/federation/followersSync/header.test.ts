import {
  MAX_COLLECTION_SYNCHRONIZATION_HEADER_LENGTH,
  formatCollectionSynchronization,
  parseCollectionSynchronization
} from '@/lib/services/federation/followersSync/header'

const DIGEST = 'a'.repeat(64)
const COLLECTION = 'https://remote.test/users/bob/followers'
const URL = 'https://remote.test/users/bob/followers_synchronization'

describe('parseCollectionSynchronization', () => {
  it('reads the header Mastodon sends', () => {
    expect(
      parseCollectionSynchronization(
        `collectionId="${COLLECTION}", digest="${DIGEST}", url="${URL}"`
      )
    ).toEqual({ collectionId: COLLECTION, url: URL, digest: DIGEST })
  })

  it('accepts any order, no spaces and an upper-case digest', () => {
    expect(
      parseCollectionSynchronization(
        `url="${URL}",digest="${DIGEST.toUpperCase()}",collectionId="${COLLECTION}"`
      )
    ).toEqual({ collectionId: COLLECTION, url: URL, digest: DIGEST })
  })

  it('round-trips what formatCollectionSynchronization writes', () => {
    const header = formatCollectionSynchronization({
      collectionId: COLLECTION,
      url: URL,
      digest: DIGEST
    })
    expect(parseCollectionSynchronization(header)).toEqual({
      collectionId: COLLECTION,
      url: URL,
      digest: DIGEST
    })
  })

  it.each([
    ['empty', ''],
    ['missing digest', `collectionId="${COLLECTION}", url="${URL}"`],
    [
      'short digest',
      `collectionId="${COLLECTION}", url="${URL}", digest="${'a'.repeat(63)}"`
    ],
    [
      'non-hex digest',
      `collectionId="${COLLECTION}", url="${URL}", digest="${'g'.repeat(64)}"`
    ],
    [
      'unterminated quote',
      `collectionId="${COLLECTION}", url="${URL}", digest="${DIGEST}`
    ],
    [
      'repeated key',
      `collectionId="${COLLECTION}", url="${URL}", url="${URL}", digest="${DIGEST}"`
    ],
    [
      'missing comma',
      `collectionId="${COLLECTION}" url="${URL}", digest="${DIGEST}"`
    ],
    [
      'trailing comma',
      `collectionId="${COLLECTION}", url="${URL}", digest="${DIGEST}",`
    ],
    [
      'non-http url',
      `collectionId="${COLLECTION}", url="javascript:alert(1)", digest="${DIGEST}"`
    ],
    [
      'too long',
      `collectionId="${COLLECTION}", url="${URL}", digest="${DIGEST}", x="${'y'.repeat(MAX_COLLECTION_SYNCHRONIZATION_HEADER_LENGTH)}"`
    ]
  ])('rejects a header that is %s', (_name, header) => {
    expect(parseCollectionSynchronization(header)).toBeNull()
  })
})

describe('formatCollectionSynchronization', () => {
  it('refuses a value that cannot be sent verbatim', () => {
    expect(
      formatCollectionSynchronization({
        collectionId: 'https://local.test/users/ä/followers',
        url: URL,
        digest: DIGEST
      })
    ).toBeNull()
    expect(
      formatCollectionSynchronization({
        collectionId: 'https://local.test/users/a"b/followers',
        url: URL,
        digest: DIGEST
      })
    ).toBeNull()
  })
})
