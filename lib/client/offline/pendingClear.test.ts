/**
 * @vitest-environment jsdom
 */
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'

import {
  clearAllOfflineData,
  getActiveOfflineSession,
  resetOfflineDbForTesting,
  setActiveOfflineSession,
  setForceMemoryOnly,
  setIndexedDBFactory
} from './offlineDb'
import { readPendingClear } from './pendingClearMarker'

const actorId = 'https://llun.test/users/alice'
const signIn = (id = actorId) =>
  setActiveOfflineSession({ actorId: id, accountId: `account-${id}` })

const failClears = () =>
  vi.spyOn(IDBObjectStore.prototype, 'clear').mockImplementation(() => {
    throw new Error('The disk is full')
  })

describe('a clear of the offline cache that fails', () => {
  beforeEach(async () => {
    await resetOfflineDbForTesting()
    window.localStorage.clear()
    setForceMemoryOnly(false)
    setIndexedDBFactory(new IDBFactory() as unknown as globalThis.IDBFactory)
    await signIn()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    setIndexedDBFactory(null)
  })

  it('leaves nothing to do when it works', async () => {
    await clearAllOfflineData()
    expect(readPendingClear('posts')).toBeNull()
    await expect(getActiveOfflineSession()).resolves.toBeNull()
  })

  it('shows nothing that was cached until it has worked', async () => {
    const clear = failClears()
    await clearAllOfflineData()
    expect(readPendingClear('posts')).not.toBeNull()
    await expect(getActiveOfflineSession()).resolves.toBeNull()

    clear.mockRestore()
    await expect(getActiveOfflineSession()).resolves.toBeNull()
    expect(readPendingClear('posts')).toBeNull()
  })

  it('keeps what is cached after the clear is made up for', async () => {
    const clear = failClears()
    await clearAllOfflineData()
    clear.mockRestore()

    await signIn('https://llun.test/users/bob')
    await expect(getActiveOfflineSession()).resolves.toMatchObject({
      actorId: 'https://llun.test/users/bob'
    })
  })

  it('tries again to delete the cached media, and holds up nothing meanwhile', async () => {
    const deleteCache = vi.fn().mockRejectedValue(new Error('no'))
    vi.stubGlobal('caches', { delete: deleteCache })
    await clearAllOfflineData()
    expect(readPendingClear('media')).not.toBeNull()
    await signIn()
    await expect(getActiveOfflineSession()).resolves.toMatchObject({ actorId })

    deleteCache.mockResolvedValue(true)
    await expect(getActiveOfflineSession()).resolves.toMatchObject({ actorId })
    expect(deleteCache).toHaveBeenLastCalledWith('activities-media-v1')
    expect(readPendingClear('media')).toBeNull()
  })

  // `crypto.randomUUID` is missing there.
  it('works on a page opened over plain HTTP', async () => {
    vi.stubGlobal('crypto', {})
    await clearAllOfflineData()
    await expect(getActiveOfflineSession()).resolves.toBeNull()
    expect(readPendingClear('posts')).toBeNull()
  })

  it('still clears when it cannot be remembered', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    await clearAllOfflineData()
    await expect(getActiveOfflineSession()).resolves.toBeNull()
  })
})
