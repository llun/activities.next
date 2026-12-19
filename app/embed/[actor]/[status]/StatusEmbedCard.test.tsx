/** @vitest-environment jsdom */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import type { StatusEmbed } from '@/lib/services/embed/statusEmbed'

import { StatusEmbedCard, pickEmbedMedia } from './StatusEmbedCard'

const image = (url: string) => ({
  id: url,
  actorId: 'https://llun.test/users/test1',
  statusId: 'status-1',
  type: 'Document',
  mediaType: 'image/jpeg',
  url,
  name: 'A photo',
  createdAt: 1,
  updatedAt: 1
})

const embed = (statusOverrides: Record<string, unknown> = {}): StatusEmbed =>
  ({
    status: {
      id: 'https://llun.test/users/test1/statuses/status-1',
      type: 'Note',
      text: '<p>Morning run</p>',
      sanitizedHtml: '<p>Morning run</p>',
      summary: null,
      attachments: [],
      createdAt: Date.UTC(2026, 11, 14, 8),
      ...statusOverrides
    },
    author: {
      id: 'https://llun.test/users/test1',
      username: 'test1',
      domain: 'llun.test',
      name: 'Test One'
    },
    links: {
      statusUrl: 'https://llun.test/@test1/status-1',
      embedUrl: 'https://llun.test/embed/@test1/status-1',
      scriptUrl: 'https://llun.test/embed.js',
      authorName: 'Test One'
    },
    counts: { replies: 1, reposts: 2, likes: 3 }
  }) as unknown as StatusEmbed

describe('StatusEmbedCard', () => {
  it('shows the author, text, counts and a link back to the post', () => {
    render(<StatusEmbedCard embed={embed()} />)

    expect(screen.getByText('Test One')).toBeInTheDocument()
    expect(screen.getByText('@test1@llun.test')).toBeInTheDocument()
    expect(screen.getByText('Morning run')).toBeInTheDocument()
    expect(screen.getByTitle('1 reply')).toBeInTheDocument()
    expect(screen.getByTitle('2 reposts')).toBeInTheDocument()
    expect(screen.getByTitle('3 likes')).toBeInTheDocument()
    const back = screen.getByRole('link', { name: /View on llun\.test/ })
    expect(back).toHaveAttribute('href', 'https://llun.test/@test1/status-1')
    expect(back).toHaveAttribute('target', '_blank')
  })

  it('shows only the warning and no media behind a content warning', () => {
    render(
      <StatusEmbedCard
        embed={embed({
          summary: 'Spoilers',
          attachments: [image('https://llun.test/a.jpg')]
        })}
      />
    )

    expect(screen.getByText('Spoilers', { exact: false })).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Show on llun.test' })
    ).toHaveAttribute('href', 'https://llun.test/@test1/status-1')
    expect(screen.queryByText('Morning run')).not.toBeInTheDocument()
    expect(screen.queryByAltText('A photo')).not.toBeInTheDocument()
  })

  it('shows the first photo with a count of the rest', () => {
    render(
      <StatusEmbedCard
        embed={embed({
          attachments: [
            image('https://llun.test/a.jpg'),
            image('https://llun.test/b.jpg'),
            image('https://llun.test/c.jpg')
          ]
        })}
      />
    )

    expect(screen.getByAltText('A photo')).toHaveAttribute(
      'src',
      'https://llun.test/a.jpg'
    )
    expect(screen.getByText('+2 photos')).toBeInTheDocument()
  })
})

describe('pickEmbedMedia', () => {
  const status = (attachments: unknown[]) =>
    ({ attachments }) as unknown as Parameters<typeof pickEmbedMedia>[0]

  it('uses a video poster, or nothing without one', () => {
    const video = {
      ...image('https://llun.test/v.mp4'),
      mediaType: 'video/mp4'
    }
    expect(pickEmbedMedia(status([video]))).toBeNull()
    expect(
      pickEmbedMedia(
        status([{ ...video, thumbnailUrl: 'https://llun.test/poster.jpg' }])
      )
    ).toEqual({ url: 'https://llun.test/poster.jpg', alt: 'A photo', more: 0 })
  })
})
