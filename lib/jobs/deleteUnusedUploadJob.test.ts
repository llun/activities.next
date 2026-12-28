import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { deleteStoredFitnessFile } from '@/lib/services/fitness-files'
import { deleteMediaFile } from '@/lib/services/medias'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID } from '@/lib/stub/seed/actor1'

import { deleteUnusedUploadJob } from './deleteUnusedUploadJob'
import { DELETE_UNUSED_UPLOAD_JOB_NAME } from './names'

const queue = vi.hoisted(() => ({ publish: vi.fn() }))
vi.mock('@/lib/services/queue', () => ({ getQueue: () => queue }))
vi.mock('@/lib/services/medias', () => ({ deleteMediaFile: vi.fn() }))
vi.mock('@/lib/services/fitness-files', () => ({
  deleteStoredFitnessFile: vi.fn()
}))

describe('deleteUnusedUploadJob', () => {
  const testDb = createTestDatabase()
  const { database } = testDb

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    await seedDatabase(database)
  })
  afterAll(async () => {
    await testDb.destroy()
  })
  beforeEach(() => {
    queue.publish.mockReset()
    vi.mocked(deleteMediaFile).mockReset().mockResolvedValue(true)
    vi.mocked(deleteStoredFitnessFile).mockReset().mockResolvedValue(true)
  })

  const run = (storage: 'media' | 'fitness', id: string, path: string) =>
    deleteUnusedUploadJob(database, {
      id: 'job',
      name: DELETE_UNUSED_UPLOAD_JOB_NAME,
      data: { storage, id, path }
    })
  const createPhoto = async (name: string) => {
    const file = (path: string) => ({
      path,
      bytes: 100,
      mimeType: 'image/png',
      metaData: { width: 8, height: 8 }
    })
    const media = await database.createMedia({
      actorId: ACTOR1_ID,
      original: file(`medias/${name}.png`),
      thumbnail: file(`medias/${name}-thumb.png`)
    })
    return String(media!.id)
  }

  it('deletes a file whose upload is gone or has another file', async () => {
    const id = await createPhoto('kept')
    for (const [mediaId, path] of [
      ['999999', 'medias/kept.png'],
      ['not-an-id', 'medias/gone.png'],
      [id, 'medias/replaced.png']
    ]) {
      await run('media', mediaId, path)
      expect(deleteMediaFile).toHaveBeenLastCalledWith(database, path)
    }
    expect(deleteMediaFile).toHaveBeenCalledTimes(3)
  })

  it('keeps the files an upload has, an edited one too', async () => {
    const id = await createPhoto('used')
    const account = (await database.getActorFromId({ id: ACTOR1_ID }))!.account!
    await database.applyMediaEdit({
      mediaId: id,
      accountId: account.id,
      baseVersion: 0,
      saveId: 'save',
      recipe: '{"v":1}',
      render: {
        path: 'medias/used-render.webp',
        bytes: 60,
        mimeType: 'image/webp',
        width: 8,
        height: 8,
        blurhash: null,
        focus: null
      }
    })
    for (const path of [
      // What the photo was uploaded as, for taking the edit back.
      'medias/used.png',
      'medias/used-render.webp',
      'medias/used-thumb.png'
    ]) {
      await run('media', id, path)
    }
    expect(deleteMediaFile).not.toHaveBeenCalled()
    expect(queue.publish).not.toHaveBeenCalled()
  })

  // An upload that was slow enough is stored only after the first one.
  it('looks once more a day after it found an upload gone', async () => {
    await run('media', '999999', 'medias/slow.png')
    expect(queue.publish).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ delaySeconds: 86_400 })
    )
    const [[again]] = queue.publish.mock.calls
    await deleteUnusedUploadJob(database, again)
    expect(deleteMediaFile).toHaveBeenCalledTimes(2)
    expect(queue.publish).toHaveBeenCalledTimes(1)
  })

  it('deletes a fitness file only when its upload is gone', async () => {
    const path = 'fitness/archive.zip'
    const file = await database.createFitnessFile({
      actorId: ACTOR1_ID,
      path,
      fileName: 'archive.zip',
      fileType: 'zip',
      mimeType: 'application/zip',
      bytes: 2048
    })
    await run('fitness', file!.id, path)
    expect(deleteStoredFitnessFile).not.toHaveBeenCalled()

    await database.deleteFitnessFile({ id: file!.id })
    await run('fitness', file!.id, path)
    expect(deleteStoredFitnessFile).toHaveBeenCalledExactlyOnceWith(
      database,
      path
    )
    expect(deleteMediaFile).not.toHaveBeenCalled()
  })

  it('fails when the file could not be deleted, so the queue tries again', async () => {
    vi.mocked(deleteMediaFile).mockResolvedValue(false)
    await expect(run('media', '999999', 'medias/a.png')).rejects.toThrow(
      'unused upload'
    )
  })
})
