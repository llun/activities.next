/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'

import { FailedBlueskyReplyNotification } from './FailedBlueskyReplyNotification'

describe('FailedBlueskyReplyNotification', () => {
  const writeText = vi.fn()

  beforeEach(() => {
    writeText.mockReset().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    })
  })

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'clipboard')
  })

  it('shows the reason, the text and a Copy text action that copies it', async () => {
    render(
      <FailedBlueskyReplyNotification
        reply={{
          text: 'Line one\nLine two',
          reason: 'Bluesky did not accept the reply.'
        }}
      />
    )

    expect(
      screen.getByText('Bluesky did not accept the reply.')
    ).toBeInTheDocument()
    const quote = document.querySelector('blockquote')
    expect(quote).toHaveTextContent('Line one Line two')
    expect(quote?.textContent).toBe('Line one\nLine two')

    fireEvent.click(screen.getByRole('button', { name: 'Copy text' }))

    expect(
      await screen.findByRole('button', { name: 'Copied' })
    ).toBeInTheDocument()
    expect(writeText).toHaveBeenCalledWith('Line one\nLine two')
  })

  it('leaves the reason out when there is none', () => {
    const { container } = render(
      <FailedBlueskyReplyNotification
        reply={{ text: 'Just the text', reason: null }}
      />
    )

    expect(screen.getByText('Just the text')).toBeInTheDocument()
    expect(container.querySelectorAll('p')).toHaveLength(0)
    expect(
      screen.getByRole('button', { name: 'Copy text' })
    ).toBeInTheDocument()
  })

  it('says the text is gone when there is no reply data', () => {
    render(<FailedBlueskyReplyNotification />)

    expect(
      screen.getByText('The text of this reply is no longer available.')
    ).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})
