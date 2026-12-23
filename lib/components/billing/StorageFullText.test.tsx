/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { getStorageFullMessage } from '@/lib/services/medias/storageFull'

import { StorageFullText } from './StorageFullText'

describe('StorageFullText', () => {
  it('links the page where more storage can be had', () => {
    const { container } = render(
      <StorageFullText>
        {`Fail to upload a.png: ${getStorageFullMessage(true)}`}
      </StorageFullText>
    )
    expect(container).toHaveTextContent(
      'Fail to upload a.png: This does not fit in your storage. You can get more under Plan & payment.'
    )
    expect(
      screen.getByRole('link', { name: 'Plan & payment' })
    ).toHaveAttribute('href', '/account/billing')
  })

  it.each([getStorageFullMessage(false), 'Plan & payment.png is too large.'])(
    'leaves "%s" as it is',
    (message) => {
      const { container } = render(<StorageFullText>{message}</StorageFullText>)
      expect(container).toHaveTextContent(message)
      expect(screen.queryByRole('link')).not.toBeInTheDocument()
    }
  )
})
