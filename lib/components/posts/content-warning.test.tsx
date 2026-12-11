/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'

import { ContentWarning } from './content-warning'

describe('ContentWarning', () => {
  it('hides content until expanded', () => {
    const onParentClick = vi.fn()
    render(
      <div onClick={onParentClick}>
        <ContentWarning summary="Spoilers">
          <p>Hidden details</p>
        </ContentWarning>
      </div>
    )

    expect(screen.getByText('Sensitive content — Spoilers')).toBeInTheDocument()
    expect(screen.queryByText('Hidden details')).not.toBeInTheDocument()

    const showButton = screen.getByRole('button', { name: 'Show content' })
    expect(showButton).toHaveAttribute('aria-expanded', 'false')
    expect(showButton).not.toHaveAttribute('aria-controls')

    fireEvent.click(showButton)

    expect(screen.getByText('Hidden details')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Hide content' })
    ).toHaveAttribute('aria-expanded', 'true')
    expect(
      screen.getByRole('button', { name: 'Hide content' })
    ).toHaveAttribute('aria-controls')
    expect(onParentClick).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Hide content' }))

    expect(screen.queryByText('Hidden details')).not.toBeInTheDocument()
  })

  it('prefixes the author summary with "Sensitive content —" both collapsed and expanded', () => {
    render(
      <ContentWarning summary="Spoilers for recent race">
        <p>Hidden details</p>
      </ContentWarning>
    )

    expect(
      screen.getByText('Sensitive content — Spoilers for recent race')
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Show content' }))

    expect(
      screen.getByText('Sensitive content — Spoilers for recent race')
    ).toBeInTheDocument()
  })

  it('renders custom emoji images in summary when matching tags are provided', () => {
    render(
      <ContentWarning
        summary="CW :blobcat: beware"
        tags={[
          {
            type: 'emoji',
            name: ':blobcat:',
            value: 'https://example.com/blobcat.png'
          }
        ]}
      >
        <p>Hidden details</p>
      </ContentWarning>
    )

    const img = screen.getByRole('img', { name: ':blobcat:' })
    expect(img).toBeInTheDocument()
    expect(img).toHaveAttribute('src', 'https://example.com/blobcat.png')
    expect(screen.getByText(/Sensitive content — CW/)).toBeInTheDocument()
    expect(screen.getByText(/beware/)).toBeInTheDocument()
  })

  it('names who set the label and keeps the content collapsed until Show', () => {
    render(
      <ContentWarning summary="Misleading" labeledBy="Bluesky Moderation">
        <p>Hidden details</p>
      </ContentWarning>
    )

    expect(
      screen.getByText(/Sensitive content — Misleading/)
    ).toBeInTheDocument()
    expect(
      screen.getByText(/labeled by Bluesky Moderation/)
    ).toBeInTheDocument()
    expect(screen.queryByText('Hidden details')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Show content' }))

    expect(screen.getByText('Hidden details')).toBeInTheDocument()
  })

  it('follows a controlled open state and reports each toggle', () => {
    const onOpenChange = vi.fn()
    const { rerender } = render(
      <ContentWarning
        summary="Spoilers"
        open={false}
        onOpenChange={onOpenChange}
      >
        <p>Hidden details</p>
      </ContentWarning>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Show content' }))
    expect(onOpenChange).toHaveBeenCalledWith(true)
    // Still closed until the owner of the state opens it.
    expect(screen.queryByText('Hidden details')).not.toBeInTheDocument()

    rerender(
      <ContentWarning summary="Spoilers" open onOpenChange={onOpenChange}>
        <p>Hidden details</p>
      </ContentWarning>
    )
    expect(screen.getByText('Hidden details')).toBeInTheDocument()
  })
})
