/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'

import { heldPost } from '@/lib/components/drafts/draftFixtures.testUtils'
import type { HeldPost } from '@/lib/types/mastodon/heldPost'

import { HeldPostDecision } from './HeldPostDecision'

const show = (patch: Partial<HeldPost> = {}, busy = false) => {
  const onRelease = vi.fn()
  const onUphold = vi.fn()
  render(
    <HeldPostDecision
      post={heldPost(patch)}
      busy={busy}
      onRelease={onRelease}
      onUphold={onUphold}
    />
  )
  return { onRelease, onUphold }
}

describe('HeldPostDecision', () => {
  it('shows the post, the reason and the author’s note', () => {
    show({ appeal: { text: 'It is a film', created_at: '' } })
    expect(screen.getByText('A post a check objects to')).toBeInTheDocument()
    expect(screen.getByText(/Reason: violence\./)).toBeInTheDocument()
    expect(screen.getByText(/It is a film/)).toHaveTextContent(
      'Note from the author: It is a film'
    )
  })

  it('takes both answers', () => {
    const { onRelease, onUphold } = show()
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }))
    expect(onRelease).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: "Don't publish" }))
    expect(onUphold).toHaveBeenCalledTimes(1)
  })

  it('takes none while one is being saved', () => {
    show({}, true)
    for (const button of screen.getAllByRole('button')) {
      expect(button).toBeDisabled()
    }
  })

  it.each<[HeldPost['state'], string[]]>([
    ['waiting', ['Publish', "Don't publish"]],
    ['upheld', ['Publish']],
    ['released', []],
    ['published', []],
    ['failed', []]
  ])('offers what a %s post still allows', (state, names) => {
    show({ state })
    expect(
      screen.queryAllByRole('button').map((button) => button.textContent)
    ).toEqual(names)
  })

  it('shows pictures only when asked', () => {
    show({
      media_attachments: [
        {
          id: 'media-1',
          type: 'image',
          url: 'https://llun.test/a.webp',
          preview_url: null,
          description: 'A knife'
        }
      ] as unknown as HeldPost['media_attachments']
    })
    expect(screen.queryByRole('img')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 attachment' }))
    expect(screen.getByRole('img', { name: 'A knife' })).toBeInTheDocument()
  })
})
