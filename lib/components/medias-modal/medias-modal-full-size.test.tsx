/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'

import { getMediaPublicDetails } from '@/lib/client'
import { PlaybackPreferencesProvider } from '@/lib/components/preferences/PlaybackPreferencesContext'
import { Attachment } from '@/lib/types/domain/attachment'

import { MediasModal } from './medias-modal'

vi.mock('@/lib/client', () => ({
  getMediaPublicDetails: vi.fn()
}))

const TIME = new Date('2026-04-26T10:00:00.000Z').getTime()

const buildAttachment = (
  id: string,
  overrides: Partial<Attachment> = {}
): Attachment => ({
  id,
  actorId: 'https://activities.local/users/llun',
  statusId: 'https://activities.local/users/llun/statuses/post-1',
  type: 'Document',
  mediaType: 'image/jpeg',
  url: `https://activities.local/media/${id}.jpg`,
  name: '',
  createdAt: TIME,
  updatedAt: TIME,
  ...overrides
})

const video = (id: string) =>
  buildAttachment(id, {
    mediaType: 'video/mp4',
    url: `https://activities.local/media/${id}.mp4`
  })

const renderModal = (medias: Attachment[]) => {
  const onClosed = vi.fn()
  render(
    <PlaybackPreferencesProvider initialAutoplayGifs={false}>
      <MediasModal medias={medias} initialSelection={0} onClosed={onClosed} />
    </PlaybackPreferencesProvider>
  )
  return { onClosed }
}

const fullSize = () => screen.queryByRole('link', { name: /^Full size/ })

describe('MediasModal full size', () => {
  beforeEach(() => {
    vi.mocked(getMediaPublicDetails).mockReset()
  })

  it('links to the stored picture on screen, in a new tab', () => {
    renderModal([buildAttachment('1'), buildAttachment('2')])

    expect(fullSize()).toHaveAttribute(
      'href',
      'https://activities.local/media/1.jpg'
    )
    expect(fullSize()).toHaveAttribute('target', '_blank')
    expect(fullSize()).toHaveAttribute('rel', 'noopener noreferrer')

    fireEvent.click(screen.getByRole('button', { name: 'Next media' }))
    expect(fullSize()).toHaveAttribute(
      'href',
      'https://activities.local/media/2.jpg'
    )
  })

  it('leaves the viewer open when it is pressed', () => {
    const { onClosed } = renderModal([buildAttachment('1')])

    fireEvent.click(fullSize() as HTMLElement)
    expect(onClosed).not.toHaveBeenCalled()
  })

  it('is offered for a picture stored on this server under a path', () => {
    renderModal([buildAttachment('1', { url: '/api/v1/files/1.webp' })])

    expect(fullSize()).toHaveAttribute('href', '/api/v1/files/1.webp')
  })

  it('is not offered for a video', () => {
    renderModal([video('1')])

    expect(fullSize()).not.toBeInTheDocument()
  })

  it('is not offered for an audio file', () => {
    renderModal([
      buildAttachment('1', {
        mediaType: 'audio/mpeg',
        url: 'https://activities.local/media/1.mp3'
      })
    ])

    expect(fullSize()).not.toBeInTheDocument()
  })

  it.each(['javascript:alert(1)', 'data:text/html,hello', ''])(
    'never links a remote attachment to %j',
    (url) => {
      renderModal([buildAttachment('1', { url })])

      expect(fullSize()).not.toBeInTheDocument()
    }
  )

  it('moves focus to Close when the next media is a video', async () => {
    renderModal([buildAttachment('1'), video('2')])
    const link = fullSize() as HTMLElement
    act(() => link.focus())

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Next media' }))
    })

    expect(fullSize()).not.toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Close media dialog' })
    ).toHaveFocus()
  })
})
