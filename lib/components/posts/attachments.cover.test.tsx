/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'

import { Attachments } from './attachments'
import {
  buildAttachment,
  buildNoteStatus,
  resetAttachmentTestState
} from './attachments.testUtils'

const cover = { label: 'Nudity', detail: 'Labeled by Bluesky Moderation' }

beforeEach(() => {
  resetAttachmentTestState()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Attachments media cover', () => {
  it('shows the cover instead of the media and its caption', () => {
    render(
      <Attachments
        status={buildNoteStatus([buildAttachment({ name: 'A heron' })])}
        onMediaSelected={vi.fn()}
        cover={cover}
      />
    )

    expect(screen.getByText('Nudity')).toBeInTheDocument()
    expect(
      screen.getByText('Labeled by Bluesky Moderation')
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show' })).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Open media: A heron' })
    ).not.toBeInTheDocument()
    expect(screen.queryByText('A heron')).not.toBeInTheDocument()
  })

  it('reveals the media and its caption after Show', () => {
    render(
      <Attachments
        status={buildNoteStatus([buildAttachment({ name: 'A heron' })])}
        onMediaSelected={vi.fn()}
        cover={cover}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Show' }))

    expect(
      screen.getByRole('button', { name: 'Open media: A heron' })
    ).toBeInTheDocument()
    expect(screen.getByText('A heron')).toBeInTheDocument()
    expect(screen.queryByText('Nudity')).not.toBeInTheDocument()
  })

  it('covers the media again in the next view after Show', () => {
    const status = buildNoteStatus([buildAttachment({ name: 'A heron' })])
    const { unmount } = render(
      <Attachments status={status} onMediaSelected={vi.fn()} cover={cover} />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Show' }))
    unmount()

    render(
      <Attachments status={status} onMediaSelected={vi.fn()} cover={cover} />
    )

    expect(screen.getByRole('button', { name: 'Show' })).toBeInTheDocument()
    expect(screen.queryByText('A heron')).not.toBeInTheDocument()
  })

  it('renders the media as before when there is no cover', () => {
    render(
      <Attachments
        status={buildNoteStatus([buildAttachment({ name: 'A heron' })])}
        onMediaSelected={vi.fn()}
        cover={null}
      />
    )

    expect(
      screen.getByRole('button', { name: 'Open media: A heron' })
    ).toBeInTheDocument()
    expect(screen.getByText('A heron')).toBeInTheDocument()
    expect(screen.queryByText('Nudity')).not.toBeInTheDocument()
  })
})
