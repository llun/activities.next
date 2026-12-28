/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'

import { getPostingDefaults } from '@/lib/client'
import { Status, StatusType } from '@/lib/types/domain/status'

import { PostBox } from './post-box'
import {
  choosePostOption,
  createNoteMock,
  editStatus,
  openPostOptions,
  profile,
  resetEditMediaMocks,
  updateNoteMock
} from './post-box.testUtils'

vi.mock('@/lib/client', () => ({
  createNote: vi.fn(),
  createPoll: vi.fn(),
  deleteUnpostedMedia: vi.fn().mockResolvedValue(undefined),
  deleteUnpostedFitnessFile: vi.fn().mockResolvedValue(true),
  getCustomEmojis: vi.fn().mockResolvedValue([]),
  getDefaultQuotePolicy: vi.fn().mockResolvedValue('public'),
  getPostingDefaults: vi.fn().mockResolvedValue({
    visibility: 'public',
    quotePolicy: 'public',
    language: 'en',
    sensitive: false
  }),
  getGallerySettings: vi.fn().mockResolvedValue({
    allowEmptyDescription: true,
    altTextAvailable: false
  }),
  getMedia: vi.fn().mockRejectedValue(new Error('details unavailable')),
  updateNote: vi.fn(),
  uploadAttachment: vi.fn(),
  uploadFitnessFile: vi.fn()
}))

vi.mock('@/lib/utils/resizeImage', () => ({
  resizeImage: vi.fn((file) => Promise.resolve(file))
}))

const parentStatus = {
  id: 'https://activities.local/users/llun/statuses/parent-1',
  url: 'https://activities.local/@llun/parent-1',
  actorId: profile.id,
  actor: profile,
  type: StatusType.enum.Note,
  text: 'a parent post',
  tags: [],
  to: [],
  cc: []
} as unknown as Status

const renderNewPost = () =>
  render(
    <PostBox
      host="activities.local"
      profile={profile}
      onDiscardReply={vi.fn()}
      onPostCreated={vi.fn()}
      onPostUpdated={vi.fn()}
      onDiscardEdit={vi.fn()}
    />
  )

const fitnessInput = (container: HTMLElement) =>
  container.querySelector(
    'input[type="file"][accept=".fit,.gpx,.tcx"]'
  ) as HTMLInputElement

describe('PostBox options menu', () => {
  const originalResizeObserver = global.ResizeObserver

  beforeEach(() => {
    resetEditMediaMocks()
  })

  afterEach(() => {
    cleanup()
    global.ResizeObserver = originalResizeObserver
  })

  it('keeps photos, emoji and Post options in the toolbar and nothing else', () => {
    render(
      <PostBox
        host="activities.local"
        profile={profile}
        isMediaUploadEnabled
        onDiscardReply={vi.fn()}
        onPostCreated={vi.fn()}
        onPostUpdated={vi.fn()}
        onDiscardEdit={vi.fn()}
      />
    )

    expect(
      screen.getByRole('button', { name: /^Add media/ })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Add emoji or sticker' })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Post options' })
    ).toBeInTheDocument()

    // The old toolbar controls are gone.
    for (const name of [
      'Add poll',
      'Add content warning',
      'Toggle preview',
      'Upload fitness activity file'
    ]) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
    }
  })

  it('offers the fitness file item on a new post', async () => {
    renderNewPost()
    await openPostOptions()

    expect(
      screen.getByRole('menuitem', { name: 'Fitness file' })
    ).toBeInTheDocument()
  })

  it('hides the fitness file item when replying', async () => {
    render(
      <PostBox
        host="activities.local"
        profile={profile}
        replyStatus={parentStatus}
        onDiscardReply={vi.fn()}
        onPostCreated={vi.fn()}
        onPostUpdated={vi.fn()}
        onDiscardEdit={vi.fn()}
      />
    )
    await openPostOptions()

    expect(
      screen.queryByRole('menuitem', { name: 'Fitness file' })
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole('menuitemcheckbox', { name: 'Poll' })
    ).toBeInTheDocument()
  })

  it('hides the fitness file item when editing', async () => {
    render(
      <PostBox
        host="activities.local"
        profile={profile}
        editStatus={editStatus}
        onDiscardReply={vi.fn()}
        onPostCreated={vi.fn()}
        onPostUpdated={vi.fn()}
        onDiscardEdit={vi.fn()}
      />
    )
    await openPostOptions()

    expect(
      screen.queryByRole('menuitem', { name: 'Fitness file' })
    ).not.toBeInTheDocument()
  })

  it('opens the fitness file picker from the menu and attaches the chosen file', async () => {
    const { container } = renderNewPost()
    const input = fitnessInput(container)
    const click = vi.spyOn(input, 'click')

    await choosePostOption('Fitness file', 'menuitem')
    expect(click).toHaveBeenCalledTimes(1)

    const file = new File(['data'], 'morning-run.gpx')
    fireEvent.change(input, { target: { files: [file] } })

    expect(await screen.findByText('morning-run.gpx')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Post' })).toBeEnabled()
  })

  it('rejects an unsupported fitness file with the same message as before', async () => {
    const { container } = renderNewPost()

    await choosePostOption('Fitness file', 'menuitem')
    fireEvent.change(fitnessInput(container), {
      target: { files: [new File(['data'], 'photo.png')] }
    })

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Invalid file type. Please upload .fit, .gpx, .tcx files only.'
    )
  })

  it('shows the warning field and the preview from their menu toggles', async () => {
    renderNewPost()

    await choosePostOption('Content warning')
    expect(screen.getByPlaceholderText('Write your warning here')).toBeVisible()

    await choosePostOption('Preview')
    expect(screen.getByText('Nothing to preview')).toBeInTheDocument()

    await choosePostOption('Content warning')
    expect(
      screen.queryByPlaceholderText('Write your warning here')
    ).not.toBeInTheDocument()
  })

  it('turns the poll editor on from the menu', async () => {
    // The poll editor renders a Radix Switch, which measures itself; jsdom has
    // no ResizeObserver.
    global.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    renderNewPost()

    await choosePostOption('Poll')

    expect(
      await screen.findByRole('button', { name: 'Remove poll' })
    ).toBeInTheDocument()
  })

  it('focuses the text with the cursor at its end when Edit opens', async () => {
    render(
      <PostBox
        host="activities.local"
        profile={profile}
        editStatus={editStatus}
        onDiscardReply={vi.fn()}
        onPostCreated={vi.fn()}
        onPostUpdated={vi.fn()}
        onDiscardEdit={vi.fn()}
      />
    )
    const box = screen.getByRole('textbox') as HTMLTextAreaElement
    await waitFor(() => expect(box).toHaveFocus())
    expect(box.selectionStart).toBe(box.value.length)
    expect(box.selectionEnd).toBe(box.value.length)
  })

  it('names the edit-mode cancel button "Cancel" (an outline, not red) and discards the edit', () => {
    const onDiscardEdit = vi.fn()
    render(
      <PostBox
        host="activities.local"
        profile={profile}
        editStatus={editStatus}
        onDiscardReply={vi.fn()}
        onPostCreated={vi.fn()}
        onPostUpdated={vi.fn()}
        onDiscardEdit={onDiscardEdit}
      />
    )

    const cancel = screen.getByRole('button', { name: 'Cancel' })
    expect(cancel).toHaveAttribute('title', 'Cancel edit')
    expect(cancel).not.toHaveClass('bg-destructive')
    fireEvent.click(cancel)

    expect(onDiscardEdit).toHaveBeenCalledTimes(1)
  })

  it('posts with the visibility and quote policy chosen on the chip', async () => {
    createNoteMock.mockResolvedValue({
      status: { id: 'new' }
    } as unknown as Awaited<ReturnType<typeof createNoteMock>>)
    renderNewPost()

    fireEvent.change(screen.getByPlaceholderText('What is on your mind?'), {
      target: { value: 'hello' }
    })
    // Who will see it is always in view beside Post.
    const chip = () =>
      screen.getByRole('button', { name: /^Set visibility, current:/ })
    await waitFor(() => expect(chip()).toHaveTextContent('Public'))
    fireEvent.keyDown(chip(), { key: 'ArrowDown' })
    fireEvent.click(
      await screen.findByRole('menuitemradio', { name: /unlisted/i })
    )
    await waitFor(() =>
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    )
    expect(chip()).toHaveTextContent('Unlisted')

    fireEvent.keyDown(chip(), { key: 'ArrowDown' })
    const quoteGroup = await screen.findByRole('group', {
      name: /who can quote/i
    })
    fireEvent.click(
      within(quoteGroup).getByRole('menuitemradio', { name: /^no one$/i })
    )
    await waitFor(() =>
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    )
    expect(chip()).toHaveAccessibleName(
      'Set visibility, current: Unlisted, No one can quote'
    )

    fireEvent.click(screen.getByRole('button', { name: 'Post' }))

    await waitFor(() => expect(createNoteMock).toHaveBeenCalled())
    expect(createNoteMock).toHaveBeenCalledWith(
      expect.objectContaining({
        visibility: 'unlisted',
        quoteApprovalPolicy: 'nobody'
      })
    )
  })

  describe('language and sensitive media', () => {
    const typePost = () =>
      fireEvent.change(screen.getByPlaceholderText('What is on your mind?'), {
        target: { value: 'hello' }
      })

    const settled = async () => {
      await waitFor(() => expect(getPostingDefaults).toHaveBeenCalled())
      await vi.mocked(getPostingDefaults).mock.results[0]?.value
    }

    it('starts from the Settings posting language and sensitive default, and sends neither until changed', async () => {
      vi.mocked(getPostingDefaults).mockResolvedValueOnce({
        visibility: 'public',
        quotePolicy: 'public',
        language: 'de',
        sensitive: true
      })
      createNoteMock.mockResolvedValue({
        status: { id: 'new' }
      } as unknown as Awaited<ReturnType<typeof createNoteMock>>)
      renderNewPost()
      await settled()

      await openPostOptions()
      expect(
        await screen.findByRole('menuitem', { name: 'Language: German' })
      ).toBeInTheDocument()
      expect(
        screen.getByRole('menuitemcheckbox', { name: 'Sensitive media' })
      ).toHaveAttribute('aria-checked', 'true')
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })

      typePost()
      fireEvent.click(screen.getByRole('button', { name: 'Post' }))

      await waitFor(() => expect(createNoteMock).toHaveBeenCalled())
      // The server applies the same defaults to an omitted field.
      const params = createNoteMock.mock.calls[0]?.[0]
      expect(params?.language).toBeUndefined()
      expect(params?.sensitive).toBeUndefined()
    })

    it('posts with the language and sensitive media chosen in Post options', async () => {
      createNoteMock.mockResolvedValue({
        status: { id: 'new' }
      } as unknown as Awaited<ReturnType<typeof createNoteMock>>)
      renderNewPost()
      await settled()
      typePost()

      await choosePostOption('Sensitive media')
      expect(
        screen.getByRole('menuitemcheckbox', { name: 'Sensitive media' })
      ).toHaveAttribute('aria-checked', 'true')

      fireEvent.click(screen.getByRole('menuitem', { name: /^Language/ }))
      fireEvent.change(
        await screen.findByRole('searchbox', { name: 'Search languages' }),
        { target: { value: 'fran' } }
      )
      fireEvent.click(screen.getByRole('menuitemradio', { name: /^French/ }))
      await waitFor(() =>
        expect(screen.queryByRole('menu')).not.toBeInTheDocument()
      )

      fireEvent.click(screen.getByRole('button', { name: 'Post' }))

      await waitFor(() => expect(createNoteMock).toHaveBeenCalled())
      expect(createNoteMock).toHaveBeenCalledWith(
        expect.objectContaining({ language: 'fr', sensitive: true })
      )

      // The next post starts from the Settings defaults again.
      await openPostOptions()
      expect(
        screen.getByRole('menuitem', { name: 'Language: English' })
      ).toBeInTheDocument()
      expect(
        screen.getByRole('menuitemcheckbox', { name: 'Sensitive media' })
      ).toHaveAttribute('aria-checked', 'false')
    })

    const renderEdit = () =>
      render(
        <PostBox
          host="activities.local"
          profile={profile}
          editStatus={{ ...editStatus, language: 'th', sensitive: true }}
          onDiscardReply={vi.fn()}
          onPostCreated={vi.fn()}
          onPostUpdated={vi.fn()}
          onDiscardEdit={vi.fn()}
        />
      )

    it('shows an edited post’s own language and sensitive flag and keeps them', async () => {
      renderEdit()
      await settled()

      await openPostOptions()
      expect(
        screen.getByRole('menuitem', { name: 'Language: Thai' })
      ).toBeInTheDocument()
      expect(
        screen.getByRole('menuitemcheckbox', { name: 'Sensitive media' })
      ).toHaveAttribute('aria-checked', 'true')
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })

      fireEvent.change(screen.getByDisplayValue('Original post text'), {
        target: { value: 'Edited text' }
      })
      fireEvent.click(screen.getByRole('button', { name: 'Update' }))

      await waitFor(() => expect(updateNoteMock).toHaveBeenCalled())
      const params = updateNoteMock.mock.calls[0]?.[0]
      expect(params?.message).toBe('Edited text')
      expect(params?.language).toBeUndefined()
      expect(params?.sensitive).toBeUndefined()
    })

    it('sends a language or sensitive change made while editing', async () => {
      renderEdit()
      await settled()

      await choosePostOption('Sensitive media')
      fireEvent.click(screen.getByRole('menuitem', { name: /^Language/ }))
      fireEvent.change(
        await screen.findByRole('searchbox', { name: 'Search languages' }),
        { target: { value: 'japanese' } }
      )
      fireEvent.click(screen.getByRole('menuitemradio', { name: /^Japanese/ }))
      await waitFor(() =>
        expect(screen.queryByRole('menu')).not.toBeInTheDocument()
      )

      fireEvent.click(screen.getByRole('button', { name: 'Update' }))

      await waitFor(() => expect(updateNoteMock).toHaveBeenCalled())
      expect(updateNoteMock).toHaveBeenCalledWith(
        expect.objectContaining({
          message: undefined,
          language: 'ja',
          sensitive: false
        })
      )
    })
  })
})
