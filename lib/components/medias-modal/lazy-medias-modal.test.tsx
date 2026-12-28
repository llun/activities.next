/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor
} from '@testing-library/react'
import { useState } from 'react'

import type { Attachment } from '@/lib/types/domain/attachment'

import { MediasModal } from './lazy-medias-modal'

// The App Router's `next/dynamic` (React.lazy based), as the browser runs it.
vi.mock('next/dynamic', async () => ({
  default: (await import('next/dist/shared/lib/app-dynamic')).default
}))

vi.mock('@/lib/client', () => ({
  getMediaPublicDetails: vi.fn().mockResolvedValue(null)
}))

const chunk = vi.hoisted(() => ({ requested: vi.fn() }))
vi.mock('./medias-modal', async (importOriginal) => {
  chunk.requested()
  return importOriginal()
})

const medias: Attachment[] = [
  {
    id: 'photo-1',
    actorId: 'https://activities.local/users/llun',
    statusId: 'https://activities.local/users/llun/statuses/1',
    type: 'Document',
    mediaType: 'image/jpeg',
    url: 'https://activities.local/media/1.jpg',
    name: 'A heron',
    createdAt: 1,
    updatedAt: 1
  }
]

const Page = () => {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button onClick={() => setOpen(true)}>Open photo</button>
      <MediasModal
        medias={open ? medias : null}
        initialSelection={0}
        onClosed={() => setOpen(false)}
      />
    </>
  )
}

// The tests run in this order: the first must find the chunk not yet loaded.
describe('lazy MediasModal', () => {
  let whenIdle: (() => void) | undefined

  beforeEach(() => {
    whenIdle = undefined
    vi.stubGlobal('requestIdleCallback', (callback: () => void) => {
      whenIdle = callback
      return 1
    })
    vi.stubGlobal('cancelIdleCallback', vi.fn())
  })

  afterEach(() => {
    // The viewer gives up its idle load as it unmounts, which needs the stub.
    cleanup()
    vi.unstubAllGlobals()
  })

  const pressPhoto = () => {
    const photo = screen.getByRole('button', { name: 'Open photo' })
    photo.focus()
    fireEvent.click(photo)
    return photo
  }

  it('opens on a first press that beats the idle load, and hands focus back', async () => {
    render(<Page />)
    expect(chunk.requested).not.toHaveBeenCalled()

    const photo = pressPhoto()
    const close = await screen.findByRole('button', {
      name: 'Close media dialog'
    })
    await waitFor(() => expect(close).toHaveFocus())
    expect(document.body.style.overflow).toBe('hidden')

    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(document.body.style.overflow).toBe('')
    await waitFor(() => expect(photo).toHaveFocus())

    // It opens again just as well.
    pressPhoto()
    expect(
      screen.getByRole('dialog', { name: 'Media viewer' })
    ).toBeInTheDocument()
  })

  it('opens in the same press once the page has been idle', async () => {
    render(<Page />)
    expect(whenIdle).toBeTypeOf('function')
    await act(async () => {
      whenIdle?.()
      await vi.dynamicImportSettled()
    })

    pressPhoto()
    expect(
      screen.getByRole('dialog', { name: 'Media viewer' })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Close media dialog' })
    ).toHaveFocus()
  })
})
