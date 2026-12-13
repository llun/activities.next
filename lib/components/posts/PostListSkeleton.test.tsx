/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import {
  SKELETON_FILL_CLASS,
  SKELETON_FILL_ROWS
} from '@/lib/components/surface/Skeleton'

import { PostFeedLoading } from './PostFeedLoading'
import { PostListSkeleton } from './PostListSkeleton'

const rowsOf = (list: Element | null) => list?.children.length ?? 0

describe('PostFeedLoading', () => {
  it('is a busy region announcing its label once, holding a header and the post list', () => {
    const { container } = render(<PostFeedLoading label="Loading bookmarks" />)

    expect(screen.getByRole('status')).toHaveTextContent('Loading bookmarks')
    expect(container.querySelector('[aria-busy="true"]')).toBeInTheDocument()
    expect(container.querySelector('h1')).toBeInTheDocument()
    expect(
      container.querySelector('[data-slot="post-list-skeleton"]')
    ).toBeInTheDocument()
    expect(container).toHaveTextContent(/^Loading bookmarks$/)
  })
})

describe('PostListSkeleton', () => {
  it('fills the screen by default, so a loading feed never stops halfway down', () => {
    const { container } = render(<PostListSkeleton />)
    const list = container.querySelector('[data-slot="post-list-skeleton"]')

    expect(rowsOf(list)).toBe(SKELETON_FILL_ROWS)
    expect(list).toHaveClass(SKELETON_FILL_CLASS)
  })

  it('draws exactly the rows asked for a short list inside a page', () => {
    const { container } = render(<PostListSkeleton rows={2} />)
    const list = container.querySelector('[data-slot="post-list-skeleton"]')

    expect(rowsOf(list)).toBe(2)
    expect(list).not.toHaveClass(SKELETON_FILL_CLASS)
  })
})
