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
  waitFor,
  within
} from '@testing-library/react'

import {
  type PostingDefaults,
  getPostingDefaults,
  uploadFitnessFile
} from '@/lib/client'
import { announcePostingDefaultsChanged } from '@/lib/client/postingDefaultsEvents'
import { createDeferred } from '@/lib/testing/deferred'
import { installFakeBroadcastChannel } from '@/lib/testing/fakeBroadcastChannel'
import type { Status } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import type { MastodonVisibility } from '@/lib/utils/getVisibility'

import { PostBox } from './post-box'
import {
  choosePostOption,
  createNoteMock,
  createPollMock,
  editStatus,
  openPostOptions,
  profile,
  resetEditMediaMocks
} from './post-box.testUtils'

vi.mock('@/lib/client', () => ({
  createNote: vi.fn(),
  createPoll: vi.fn(),
  deleteUnpostedMedia: vi.fn().mockResolvedValue(undefined),
  deleteUnpostedFitnessFile: vi.fn().mockResolvedValue(true),
  getCustomEmojis: vi.fn().mockResolvedValue([]),
  getPostingDefaults: vi.fn(),
  getGallerySettings: vi.fn().mockResolvedValue({
    allowEmptyDescription: true,
    altTextAvailable: false
  }),
  getMedia: vi.fn().mockRejectedValue(new Error('details unavailable')),
  updateNote: vi.fn(),
  uploadAttachment: vi.fn(),
  uploadFitnessFile: vi.fn().mockResolvedValue({ id: 'fitness-1' })
}))

const defaults = (
  visibility?: MastodonVisibility,
  quotePolicy: PostingDefaults['quotePolicy'] = 'public'
): PostingDefaults => ({
  visibility,
  quotePolicy,
  language: 'en',
  sensitive: false
})

/** A post of the author's own, so replying to it pre-fills no mention. */
const target = (visibility: 'public' | 'private') =>
  ({
    ...editStatus,
    id: `${profile.id}/statuses/${visibility}`,
    attachments: [],
    to:
      visibility === 'public'
        ? [ACTIVITY_STREAM_PUBLIC]
        : [profile.followersUrl],
    cc: []
  }) as unknown as Status

const workout = new File(['<gpx/>'], 'run.gpx', { type: 'application/gpx+xml' })

type Props = Partial<React.ComponentProps<typeof PostBox>>

const composer = (props: Props = {}) => (
  <PostBox
    host="activities.local"
    profile={profile}
    onDiscardReply={vi.fn()}
    onPostCreated={vi.fn()}
    onPostUpdated={vi.fn()}
    onDiscardEdit={vi.fn()}
    {...props}
  />
)

const chip = () =>
  screen.getByRole('button', { name: /^(Set visibility, current|Visibility):/ })

const pick = async (name: RegExp, group: string | RegExp = 'Visibility') => {
  fireEvent.keyDown(chip(), { key: 'ArrowDown' })
  fireEvent.click(
    within(await screen.findByRole('group', { name: group })).getByRole(
      'menuitemradio',
      { name }
    )
  )
  await waitFor(() =>
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  )
}

const type = (value: string) =>
  fireEvent.change(screen.getByPlaceholderText('What is on your mind?'), {
    target: { value }
  })

/** Sends what is typed and returns what the request carried. */
const send = async (text: string) => {
  const sent = createNoteMock.mock.calls.length
  type(text)
  fireEvent.click(screen.getByRole('button', { name: 'Post' }))
  await waitFor(() => expect(createNoteMock).toHaveBeenCalledTimes(sent + 1))
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Posting…' })).toBeNull()
  )
  return createNoteMock.mock.calls[sent][0]
}

const attachWorkout = (container: HTMLElement) =>
  fireEvent.change(
    container.querySelector(
      'input[type="file"][accept=".fit,.gpx,.tcx"]'
    ) as HTMLInputElement,
    { target: { files: [workout] } }
  )

describe('PostBox posting privacy', () => {
  beforeEach(() => {
    resetEditMediaMocks()
    vi.mocked(getPostingDefaults).mockResolvedValue(defaults('private'))
  })

  afterEach(cleanup)

  it('opens on the saved posting privacy, sends it and returns to it', async () => {
    render(composer())
    await waitFor(() => expect(chip()).toHaveTextContent('Followers'))

    await pick(/^unlisted/i)
    expect((await send('first')).visibility).toBe('unlisted')

    expect(chip()).toHaveTextContent('Followers')
    expect((await send('second')).visibility).toBe('private')
  })

  it('returns to the saved posting privacy and quote policy after a poll', async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    )
    vi.mocked(getPostingDefaults).mockResolvedValue(
      defaults('private', 'nobody')
    )
    render(composer())
    await waitFor(() => expect(chip()).toHaveTextContent('Followers'))
    await pick(/^public/i)
    type('Which one?')
    await choosePostOption('Poll')
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))

    await waitFor(() =>
      expect(createPollMock).toHaveBeenCalledWith(
        expect.objectContaining({
          visibility: 'public',
          quoteApprovalPolicy: 'nobody'
        })
      )
    )
    await waitFor(() =>
      expect(chip()).toHaveAccessibleName(
        'Set visibility, current: Followers, No one can quote'
      )
    )
    vi.unstubAllGlobals()
  })

  describe('while it is not known', () => {
    it('names no audience and leaves it to the server for a post sent meanwhile', async () => {
      const loading = createDeferred<PostingDefaults>()
      vi.mocked(getPostingDefaults).mockReturnValue(loading.promise)
      render(composer())
      expect(chip()).toHaveTextContent('Default')

      expect((await send('early')).visibility).toBeUndefined()

      await act(async () => loading.resolve(defaults('private')))
      expect(chip()).toHaveTextContent('Followers')
      expect((await send('later')).visibility).toBe('private')
    })

    it('never sends Public or Anyone in its place when the request failed', async () => {
      vi.mocked(getPostingDefaults).mockResolvedValue({
        language: 'en',
        sensitive: false
      })
      render(composer())
      await act(async () => {})

      expect(chip()).toHaveTextContent('Default')
      for (const text of ['one', 'two']) {
        const sent = await send(text)
        expect(sent.visibility).toBeUndefined()
        expect(sent.quoteApprovalPolicy).toBeUndefined()
      }
    })

    it('leaves who can quote to the server until the answer, then uses it', async () => {
      const loading = createDeferred<PostingDefaults>()
      vi.mocked(getPostingDefaults).mockReturnValue(loading.promise)
      render(composer())
      await pick(/^public/i)
      expect(chip()).toHaveAccessibleName(
        'Set visibility, current: Public, default for who can quote'
      )

      expect((await send('early')).quoteApprovalPolicy).toBeUndefined()

      await act(async () => loading.resolve(defaults('public', 'nobody')))
      expect(chip()).toHaveAccessibleName(
        'Set visibility, current: Public, No one can quote'
      )
      expect((await send('later')).quoteApprovalPolicy).toBe('nobody')
    })

    it('takes the answer that comes while a post is being sent for the next one', async () => {
      const loading = createDeferred<PostingDefaults>()
      vi.mocked(getPostingDefaults).mockReturnValue(loading.promise)
      const sending = createDeferred<void>()
      const answer = createNoteMock.getMockImplementation()
      createNoteMock.mockImplementationOnce(async (params) => {
        await sending.promise
        return answer!(params)
      })
      render(composer())
      type('early')
      fireEvent.click(screen.getByRole('button', { name: 'Post' }))
      await waitFor(() => expect(createNoteMock).toHaveBeenCalledTimes(1))
      expect(createNoteMock.mock.calls[0][0].quoteApprovalPolicy).toBe(
        undefined
      )

      await act(async () => loading.resolve(defaults('private', 'nobody')))
      await act(async () => sending.resolve())

      await waitFor(() =>
        expect(chip()).toHaveAccessibleName(
          'Set visibility, current: Followers, No one can quote'
        )
      )
      expect(await send('later')).toMatchObject({
        visibility: 'private',
        quoteApprovalPolicy: 'nobody'
      })
    })

    it('retries a failed send exactly as it was, after the answer too', async () => {
      const loading = createDeferred<PostingDefaults>()
      vi.mocked(getPostingDefaults).mockReturnValue(loading.promise)
      createNoteMock.mockRejectedValueOnce(new Error('connection lost'))
      render(composer())
      const first = await send('once')

      await act(async () => loading.resolve(defaults('private', 'nobody')))
      const retry = await send('once')

      // Another request under a new key could post it twice.
      expect(retry).toEqual(first)
      expect(chip()).toHaveTextContent('Followers')
    })

    it('keeps what the author picked before the answer', async () => {
      const loading = createDeferred<PostingDefaults>()
      vi.mocked(getPostingDefaults).mockReturnValue(loading.promise)
      render(composer())
      await pick(/^public/i)
      await pick(/^followers/i, /^who can quote/i)

      await act(async () => loading.resolve(defaults('private', 'nobody')))

      expect(chip()).toHaveTextContent('Public')
      expect(await send('picked')).toMatchObject({
        visibility: 'public',
        quoteApprovalPolicy: 'followers'
      })
    })
  })

  describe('changed while the composer is open', () => {
    beforeEach(() => {
      installFakeBroadcastChannel()
      vi.mocked(getPostingDefaults).mockResolvedValue(defaults('public'))
    })

    afterEach(() => {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    })

    const open = async (props: Props = {}) => {
      const view = render(composer(props))
      await act(async () => {})
      return view
    }
    const save = async (...saved: Parameters<typeof defaults>) => {
      vi.mocked(getPostingDefaults).mockResolvedValue(defaults(...saved))
      await act(async () => announcePostingDefaultsChanged())
    }

    it('an empty composer follows at once', async () => {
      await open()
      await save('private', 'nobody')

      expect(chip()).toHaveAccessibleName(
        'Set visibility, current: Followers, No one can quote'
      )
      expect(await send('new')).toMatchObject({
        visibility: 'private',
        quoteApprovalPolicy: 'nobody'
      })
    })

    it('claims nothing while it reads them again, nor when that fails', async () => {
      await open()
      const loading = createDeferred<PostingDefaults>()
      vi.mocked(getPostingDefaults).mockReturnValue(loading.promise)
      await act(async () => announcePostingDefaultsChanged())
      expect(chip()).toHaveTextContent('Default')

      await act(async () =>
        loading.resolve({ language: 'en', sensitive: false })
      )
      const sent = await send('new')
      expect(sent.visibility).toBeUndefined()
      expect(sent.quoteApprovalPolicy).toBeUndefined()
    })

    it('a composer with text follows a narrower one at once', async () => {
      await open()
      type('half written')
      await save('private', 'nobody')

      expect(await send('written')).toMatchObject({
        visibility: 'private',
        quoteApprovalPolicy: 'nobody'
      })
    })

    it('a composer with text follows a wider one once it is emptied', async () => {
      vi.mocked(getPostingDefaults).mockResolvedValue(
        defaults('private', 'nobody')
      )
      await open()
      type('half written')
      await save('public', 'public')
      expect(chip()).toHaveAccessibleName(
        'Set visibility, current: Followers, No one can quote'
      )

      type('')
      await waitFor(() =>
        expect(chip()).toHaveAccessibleName('Set visibility, current: Public')
      )
    })

    it('a composer with text takes a wider one for the next post', async () => {
      vi.mocked(getPostingDefaults).mockResolvedValue(defaults('private'))
      await open()
      type('half written')
      await save('public')

      expect((await send('written')).visibility).toBe('private')
      expect((await send('next')).visibility).toBe('public')
    })

    it('an empty quote follows a narrower one and not a wider one', async () => {
      await open({ quotedStatus: target('public') })
      await save('private', 'nobody')
      expect(chip()).toHaveAccessibleName(
        'Set visibility, current: Followers, No one can quote'
      )

      await save('public', 'public')
      expect(chip()).toHaveAccessibleName(
        'Set visibility, current: Followers, No one can quote'
      )
    })

    it.each([
      ['private', 'Visibility: Followers, No one can quote'],
      ['public', 'Visibility: Public']
    ] as const)(
      'an edit of a %s post without text never follows',
      async (visibility, shown) => {
        await open({
          editStatus: { ...target(visibility), text: '' } as typeof editStatus
        })
        expect(chip()).toHaveAccessibleName(shown)

        await save('unlisted', 'public')
        expect(chip()).toHaveAccessibleName(shown)
        await save('direct', 'nobody')
        expect(chip()).toHaveAccessibleName(shown)
      }
    )

    it('follows for who can quote when only the visibility was picked', async () => {
      await open()
      type('half written')
      await pick(/^unlisted/i)
      await save('private', 'nobody')

      expect(chip()).toHaveAccessibleName(
        'Set visibility, current: Unlisted, No one can quote'
      )
    })

    it('an empty composer follows again after a pick was sent', async () => {
      await open()
      await pick(/^unlisted/i)
      await send('picked')
      await save('private')

      expect(chip()).toHaveTextContent('Followers')
    })

    it('a workout keeps the post for followers at most, also once removed', async () => {
      const { container } = await open()
      attachWorkout(container)
      await save('unlisted')
      expect(chip()).toHaveTextContent('Followers')

      fireEvent.click(
        screen.getByRole('button', { name: 'Remove selected fitness file' })
      )
      await waitFor(() => expect(screen.queryByText('run.gpx')).toBeNull())
      expect(chip()).toHaveTextContent('Followers')
      await save('public')
      expect(chip()).toHaveTextContent('Followers')

      await save('direct')
      expect(chip()).toHaveTextContent('Direct')
    })

    it('a workout removed before the answer leaves the post for followers', async () => {
      const loading = createDeferred<PostingDefaults>()
      vi.mocked(getPostingDefaults).mockReturnValue(loading.promise)
      const { container } = await open()
      attachWorkout(container)
      fireEvent.click(
        screen.getByRole('button', { name: 'Remove selected fitness file' })
      )
      await act(async () => loading.resolve(defaults('public')))

      expect(chip()).toHaveTextContent('Followers')
    })

    it('a post written after a failed one was cleared follows', async () => {
      await open()
      createNoteMock.mockRejectedValueOnce(new Error('connection lost'))
      const first = await send('once')
      await save('private', 'nobody')
      expect(chip()).toHaveTextContent('Public')

      type('')
      const second = await send('something else')
      expect(second).toMatchObject({
        visibility: 'private',
        quoteApprovalPolicy: 'nobody'
      })
      expect(second.idempotencyKey).not.toBe(first.idempotencyKey)
    })

    it('a failed poll follows once a choice is changed', async () => {
      vi.stubGlobal(
        'ResizeObserver',
        class {
          observe() {}
          unobserve() {}
          disconnect() {}
        }
      )
      await open()
      type('Which one?')
      await choosePostOption('Poll')
      createPollMock.mockRejectedValueOnce(new Error('connection lost'))
      fireEvent.click(screen.getByRole('button', { name: 'Post' }))
      await screen.findByText('connection lost')
      await save('private')
      expect(chip()).toHaveTextContent('Public')

      fireEvent.change(screen.getByPlaceholderText('Choice 1'), {
        target: { value: 'this one' }
      })
      expect(chip()).toHaveTextContent('Followers')
    })

    it('follows a narrower one saved during a send that fails before the post', async () => {
      const upload = createDeferred<never>()
      vi.mocked(uploadFitnessFile).mockReturnValueOnce(upload.promise)
      const { container } = await open()
      type('ride')
      attachWorkout(container)
      fireEvent.click(screen.getByRole('button', { name: 'Post' }))
      await waitFor(() => expect(uploadFitnessFile).toHaveBeenCalled())
      await save('direct', 'nobody')
      expect(chip()).toHaveTextContent('Followers')

      await act(async () => upload.reject(new Error('upload failed')))
      expect(createNoteMock).not.toHaveBeenCalled()
      expect(await send('ride')).toMatchObject({
        visibility: 'direct',
        quoteApprovalPolicy: 'nobody'
      })
    })

    it('never replaces a pick, even one that matched the old setting', async () => {
      await open()
      await pick(/^public/i)
      await save('private')

      expect(chip()).toHaveTextContent('Public')
      expect((await send('picked')).visibility).toBe('public')
      expect(chip()).toHaveTextContent('Followers')
    })

    it('a reply follows for who can quote it only', async () => {
      await open({ replyStatus: target('public') })
      await save('private', 'nobody')

      expect(await send('a reply')).toMatchObject({
        visibility: 'public',
        quoteApprovalPolicy: 'nobody'
      })
    })

    it('leaves a post being retried as it was', async () => {
      await open()
      createNoteMock.mockRejectedValueOnce(new Error('connection lost'))
      const first = await send('once')
      await save('private', 'nobody')
      expect(await send('once')).toEqual(first)
    })

    it('uses the answer to the latest save', async () => {
      await open()
      const slow = createDeferred<PostingDefaults>()
      vi.mocked(getPostingDefaults).mockReturnValueOnce(slow.promise)
      await act(async () => announcePostingDefaultsChanged())
      await save('private')
      await act(async () => slow.resolve(defaults('unlisted')))

      expect(chip()).toHaveTextContent('Followers')
    })

    it('reads them again when it comes back into sight after a minute', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      const { rerender } = await open({ isVisible: true })
      const reopen = async () => {
        rerender(composer({ isVisible: false }))
        rerender(composer({ isVisible: true }))
        await act(async () => {})
      }
      vi.mocked(getPostingDefaults).mockResolvedValue(defaults('private'))
      vi.mocked(getPostingDefaults).mockClear()

      await reopen()
      expect(getPostingDefaults).not.toHaveBeenCalled()

      vi.setSystemTime(Date.now() + 61_000)
      await reopen()
      expect(getPostingDefaults).toHaveBeenCalledTimes(1)
      expect(chip()).toHaveTextContent('Followers')
    })
  })

  it('never uses the posting privacy of another profile', async () => {
    vi.mocked(getPostingDefaults).mockResolvedValueOnce(defaults('public'))
    const { rerender } = render(composer())
    await waitFor(() => expect(chip()).toHaveTextContent('Public'))

    const loading = createDeferred<PostingDefaults>()
    vi.mocked(getPostingDefaults).mockReturnValue(loading.promise)
    rerender(composer({ profile: { ...profile, id: `${profile.id}-other` } }))
    await waitFor(() => expect(chip()).toHaveTextContent('Default'))

    await act(async () => loading.resolve(defaults('private')))
    expect(chip()).toHaveTextContent('Followers')
  })

  it('never shows the language or sensitive flag of another profile', async () => {
    vi.mocked(getPostingDefaults).mockResolvedValueOnce({
      ...defaults('public'),
      language: 'de',
      sensitive: true
    })
    const { rerender } = render(composer())
    await waitFor(() => expect(chip()).toHaveTextContent('Public'))

    vi.mocked(getPostingDefaults).mockResolvedValue({
      language: 'en',
      sensitive: false
    })
    rerender(composer({ profile: { ...profile, id: `${profile.id}-other` } }))
    await act(async () => {})

    await openPostOptions()
    expect(
      screen.getByRole('menuitem', { name: 'Language: English' })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('menuitemcheckbox', { name: 'Sensitive media' })
    ).toHaveAttribute('aria-checked', 'false')
  })

  describe('replies, quotes and edits', () => {
    it('a reply follows the post it answers, also after one was sent', async () => {
      const { rerender } = render(composer({ replyStatus: target('public') }))
      await act(async () => {})
      expect(chip()).toHaveTextContent('Public')
      expect((await send('a reply')).visibility).toBe('public')
      expect(chip()).toHaveTextContent('Public')

      // Closing the reply leaves a new post.
      rerender(composer())
      await waitFor(() => expect(chip()).toHaveTextContent('Followers'))
    })

    it('a reply to a narrower post stays as narrow under a public default', async () => {
      vi.mocked(getPostingDefaults).mockResolvedValue(defaults('public'))
      render(composer({ replyStatus: target('private') }))
      await act(async () => {})

      expect(chip()).toHaveTextContent('Followers')
      expect((await send('a reply')).visibility).toBe('private')
    })

    it('a quote is a new post, and closing it opens another', async () => {
      const { rerender } = render(composer({ quotedStatus: target('public') }))
      await waitFor(() => expect(chip()).toHaveTextContent('Followers'))
      await pick(/^public/i)

      rerender(composer())
      await waitFor(() => expect(chip()).toHaveTextContent('Followers'))
    })

    it('an edit shows the post’s own audience until it is closed', async () => {
      const { rerender } = render(
        composer({ editStatus: target('public') as typeof editStatus })
      )
      await act(async () => {})
      expect(chip()).toHaveTextContent('Public')

      rerender(composer())
      await waitFor(() => expect(chip()).toHaveTextContent('Followers'))
    })
  })

  describe('with a workout', () => {
    it.each([
      ['public', 'Followers', 'private'],
      ['unlisted', 'Followers', 'private'],
      ['private', 'Followers', 'private'],
      ['direct', 'Direct', 'direct']
    ] as const)(
      'narrows a %s default to followers at most',
      async (saved, label, sent) => {
        vi.mocked(getPostingDefaults).mockResolvedValue(defaults(saved))
        const { container } = render(composer())
        await waitFor(() => expect(chip()).not.toHaveTextContent('Default'))

        attachWorkout(container)

        expect(chip()).toHaveTextContent(label)
        expect((await send('ride')).visibility).toBe(sent)
      }
    )

    // A workout shared to the app is there before the answer.
    it('is for followers until a narrower default arrives', async () => {
      const loading = createDeferred<PostingDefaults>()
      vi.mocked(getPostingDefaults).mockReturnValue(loading.promise)
      render(composer({ initialFitnessFile: workout }))
      expect(chip()).toHaveTextContent('Followers')

      await act(async () => loading.resolve(defaults('direct')))

      expect(chip()).toHaveTextContent('Direct')
    })

    it('sends followers-only when the default never arrives', async () => {
      vi.mocked(getPostingDefaults).mockResolvedValue(defaults(undefined))
      render(composer({ initialFitnessFile: workout }))
      await act(async () => {})

      expect((await send('ride')).visibility).toBe('private')
    })
  })
})
