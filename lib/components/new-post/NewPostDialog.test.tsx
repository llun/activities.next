/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'

import {
  NewPostDialog,
  type NewPostDialogProps
} from '@/lib/components/new-post/NewPostDialog'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type { Status } from '@/lib/types/domain/status'

const mocks = vi.hoisted(() => ({ mounts: 0, isVisible: false }))

// A composer that holds what is typed in its own state, like PostBox.
vi.mock('@/lib/components/post-box/post-box', async () => {
  const { useEffect, useState } = await import('react')
  return {
    PostBox: ({
      onPostCreated,
      onHandedOff,
      isVisible
    }: {
      onPostCreated: (status: Status) => void
      onHandedOff: () => void
      isVisible: boolean
    }) => {
      mocks.isVisible = isVisible
      const [text, setText] = useState('')
      useEffect(() => {
        mocks.mounts += 1
      }, [])
      return (
        <form>
          <textarea
            aria-label="Post text"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <button
            type="button"
            onClick={() => onPostCreated({ id: 's1' } as Status)}
          >
            Post
          </button>
          <button type="button" onClick={onHandedOff}>
            Keep as draft
          </button>
        </form>
      )
    }
  }
})

const profile = {
  id: 'https://example.test/users/alex',
  username: 'alex',
  domain: 'example.test'
} as ActorProfile

const Host = (props: Partial<NewPostDialogProps>) => {
  const [open, setOpen] = useState(true)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Reopen
      </button>
      <NewPostDialog
        open={open}
        onOpenChange={setOpen}
        host="example.test"
        profile={profile}
        isMediaUploadEnabled
        onPosted={() => setOpen(false)}
        onCloseAutoFocus={() => {}}
        {...props}
      />
    </>
  )
}

describe('NewPostDialog', () => {
  beforeEach(() => {
    mocks.mounts = 0
  })

  it('is titled New post and focuses the text', () => {
    render(<Host />)
    expect(screen.getByRole('dialog', { name: 'New post' })).toBeInTheDocument()
    expect(screen.getByLabelText('Post text')).toHaveFocus()
  })

  it('keeps what was written across Close and reopen, in the same composer', () => {
    render(<Host />)
    fireEvent.change(screen.getByLabelText('Post text'), {
      target: { value: 'Kingfisher at the weir' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }))
    expect(screen.getByLabelText('Post text')).toHaveValue(
      'Kingfisher at the weir'
    )
    expect(mocks.mounts).toBe(1)
  })

  it('tells the composer it keeps when it is out of sight', () => {
    render(<Host />)
    expect(mocks.isVisible).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(mocks.isVisible).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }))
    expect(mocks.isVisible).toBe(true)
  })

  it('closes when the composer hands the post to Drafts or the send queue', () => {
    render(<Host />)
    fireEvent.click(screen.getByRole('button', { name: 'Keep as draft' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('hands focus back through onCloseAutoFocus when it closes', async () => {
    const onCloseAutoFocus = vi.fn()
    render(<Host onCloseAutoFocus={onCloseAutoFocus} />)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(onCloseAutoFocus).toHaveBeenCalledTimes(1))
  })

  it('reports a created post', () => {
    const onPosted = vi.fn()
    render(<Host onPosted={onPosted} />)
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    expect(onPosted).toHaveBeenCalledWith({ id: 's1' })
  })
})
