/**
 * @vitest-environment jsdom
 */
import { resizeImage } from '@/lib/utils/resizeImage'

import {
  PREPARE_TIMEOUT_MS,
  prepareComposerMediaFiles
} from './prepareComposerMediaFiles'

vi.mock('@/lib/utils/resizeImage', () => ({ resizeImage: vi.fn() }))

const options = { maxMediaFileSize: 1000, maxAttachments: 4 }
const photo = (name: string) => new File([name], name, { type: 'image/png' })

describe('prepareComposerMediaFiles', () => {
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:photo')
    URL.revokeObjectURL = vi.fn()
    vi.mocked(resizeImage).mockImplementation((file) => Promise.resolve(file))
  })
  afterEach(() => vi.useRealTimers())

  it('gives a photo up that never gets ready, and keeps the rest', async () => {
    vi.useFakeTimers()
    vi.mocked(resizeImage).mockReturnValueOnce(new Promise(() => undefined))
    const done = prepareComposerMediaFiles(
      [photo('heron.png'), photo('egret.png')],
      options
    )
    await vi.advanceTimersByTimeAsync(PREPARE_TIMEOUT_MS)
    const { attachments, failedFileNames } = await done
    expect(failedFileNames).toEqual(['heron.png'])
    expect(attachments.map(({ file }) => file?.name)).toEqual(['egret.png'])
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1)
  })

  it('names a photo the browser cannot show', async () => {
    vi.mocked(URL.createObjectURL).mockImplementationOnce(() => {
      throw new Error('broken')
    })
    const { failedFileNames } = await prepareComposerMediaFiles(
      [photo('heron.png')],
      options
    )
    expect(failedFileNames).toEqual(['heron.png'])
  })
})
