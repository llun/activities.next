/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor
} from '@testing-library/react'
import { useState } from 'react'

import type { Attachment } from '@/lib/types/domain/attachment'

import { preloadMediasModal } from './lazy-medias-modal'
import { OwnPostMediasModal } from './own-post-medias-modal'

// The App Router's `next/dynamic` (React.lazy based), which rethrows a failed
// import as a render error; vitest otherwise resolves the Pages Router one.
vi.mock('next/dynamic', async () => ({
  default: (await import('next/dist/shared/lib/app-dynamic')).default
}))

vi.mock('@/lib/client', () => ({
  getMediaPublicDetails: vi.fn().mockResolvedValue(null)
}))

const chunk = vi.hoisted(() => ({ fails: true }))

vi.mock('@/lib/components/gallery/MediaAlbumsControl', () => ({
  get MediaAlbumsControl() {
    if (chunk.fails) throw new Error('Loading chunk failed')
    return () => <button>In 1 album</button>
  }
}))
vi.mock('@/lib/components/gallery/GalleryEditDetailsDialog', () => ({
  get GalleryEditDetailsDialog() {
    if (chunk.fails) throw new Error('Loading chunk failed')
    return () => <div role="dialog" aria-label="Edit details" />
  }
}))

const OWNER = 'https://activities.local/users/llun'
const medias: Attachment[] = [
  {
    id: 'photo-1',
    actorId: OWNER,
    statusId: `${OWNER}/statuses/1`,
    type: 'Document',
    mediaType: 'image/jpeg',
    url: 'https://activities.local/media/1.jpg',
    mediaId: 'media-1',
    name: '',
    createdAt: 1,
    updatedAt: 1
  }
]

const Page = () => {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button onClick={() => setOpen(true)}>Open photo</button>
      <OwnPostMediasModal
        medias={open ? medias : null}
        initialSelection={0}
        albumsOwnerId={OWNER}
        onClosed={() => setOpen(false)}
      />
    </>
  )
}

const press = (name: string) => {
  const button = screen.getByRole('button', { name })
  button.focus()
  fireEvent.click(button)
  return button
}
const queryViewer = () => screen.queryByRole('dialog', { name: 'Media viewer' })

// The tests run in this order: code that has loaded once stays loaded, so the
// one that loads Edit comes last.
describe('the viewer of an own photo when the owner`s tools cannot load', () => {
  // The viewer itself is there, as it is in the offline shell.
  beforeAll(async () => {
    await preloadMediasModal()
  })

  beforeEach(() => {
    chunk.fails = true
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.stubGlobal('requestIdleCallback', () => 1)
    vi.stubGlobal('cancelIdleCallback', vi.fn())
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const openViewer = async () => {
    render(<Page />)
    press('Open photo')
    await waitFor(() => expect(screen.queryByText('Loading albums')).toBeNull())
    expect(queryViewer()).toBeInTheDocument()
  }

  it('stands without the albums button, which the next opening loads', async () => {
    await openViewer()
    expect(screen.queryByRole('button', { name: /album/ })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()

    chunk.fails = false
    press('Close media dialog')
    press('Open photo')
    expect(
      await screen.findByRole('button', { name: 'In 1 album' })
    ).toBeInTheDocument()
  })

  it('leaves the message behind when the viewer closes', async () => {
    await openViewer()
    press('Edit')
    await screen.findByRole('alert')
    press('Close media dialog')
    press('Open photo')

    expect(queryViewer()).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says inside the viewer that Edit could not load, and tries again', async () => {
    await openViewer()
    const edit = press('Edit')

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent("Couldn't load")
    expect(queryViewer()).toContainElement(alert)
    // A press on the message is not one on the backdrop.
    fireEvent.click(alert)
    expect(queryViewer()).toBeInTheDocument()

    press('Close')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(edit).toHaveFocus()

    press('Edit')
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    chunk.fails = false
    press('Edit')
    expect(
      await screen.findByRole('dialog', { name: 'Edit details' })
    ).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
