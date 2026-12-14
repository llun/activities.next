/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'

import { FramedList, FramedListItem } from './FramedList'

describe('FramedList', () => {
  it('is a named list of its rows', () => {
    render(
      <FramedList aria-label="People">
        <FramedListItem>One</FramedListItem>
        <FramedListItem>Two</FramedListItem>
      </FramedList>
    )
    expect(screen.getByRole('list', { name: 'People' })).toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
  })

  it('turns a row with an href into a link', () => {
    render(
      <FramedList>
        <FramedListItem href="/people/1">One</FramedListItem>
      </FramedList>
    )
    expect(screen.getByRole('link', { name: 'One' })).toHaveAttribute(
      'href',
      '/people/1'
    )
  })

  it('ends a link row in a chevron, the content laid out before it', () => {
    const onPointerEnter = vi.fn()
    render(
      <FramedList>
        <FramedListItem
          href="/people/1"
          chevron
          className="grid grid-cols-2"
          linkProps={{ onPointerEnter }}
        >
          One
        </FramedListItem>
      </FramedList>
    )
    const link = screen.getByRole('link', { name: 'One' })
    expect(link).toHaveClass('flex', 'hover:bg-muted')
    expect(link).not.toHaveClass('grid')
    expect(link.firstElementChild).toHaveClass('grid', 'grid-cols-2')
    expect(link.querySelector('[data-slot="row-chevron"]')).toHaveAttribute(
      'aria-hidden',
      'true'
    )
    fireEvent.pointerEnter(link)
    expect(onPointerEnter).toHaveBeenCalled()
  })

  it('renders a footer after the rows', () => {
    render(
      <FramedList footer={<span>Show more</span>}>
        <FramedListItem>One</FramedListItem>
      </FramedList>
    )
    expect(
      screen
        .getByText('One')
        .compareDocumentPosition(screen.getByText('Show more')) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })
})
