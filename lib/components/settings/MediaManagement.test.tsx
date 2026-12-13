/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'

import { deleteAccountMedia } from '@/lib/client'

import { MediaManagement } from './MediaManagement'

// Mock next/navigation
vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({
    push: vi.fn()
  }))
}))

vi.mock('@/lib/client', () => ({
  deleteAccountMedia: vi.fn()
}))

describe('MediaManagement', () => {
  describe('pagination state sync', () => {
    it('updates displayed items when medias prop changes', async () => {
      const firstPageMedias = [
        {
          id: 'media-1',
          actorId: 'https://example.com/users/alice',
          bytes: 1024,
          mimeType: 'image/png',
          width: 800,
          height: 600,
          url: '/api/v1/files/test-1.png'
        }
      ]

      const secondPageMedias = [
        {
          id: 'media-2',
          actorId: 'https://example.com/users/alice',
          bytes: 2048,
          mimeType: 'image/png',
          width: 800,
          height: 600,
          url: '/api/v1/files/test-2.png'
        }
      ]

      const { rerender } = render(
        <MediaManagement
          used={3072}
          limit={10485760}
          medias={firstPageMedias}
          currentPage={1}
          itemsPerPage={25}
          totalItems={2}
        />
      )

      expect(screen.getByText('ID: media-1')).toBeInTheDocument()
      expect(screen.queryByText('ID: media-2')).not.toBeInTheDocument()

      rerender(
        <MediaManagement
          used={3072}
          limit={10485760}
          medias={secondPageMedias}
          currentPage={2}
          itemsPerPage={25}
          totalItems={2}
        />
      )

      await waitFor(() => {
        expect(screen.getByText('ID: media-2')).toBeInTheDocument()
        expect(screen.queryByText('ID: media-1')).not.toBeInTheDocument()
      })
    })
  })

  describe('post link generation', () => {
    it('generates correct link for local actor', () => {
      const medias = [
        {
          id: 'media-1',
          actorId: 'https://example.com/users/alice',
          bytes: 1024,
          mimeType: 'image/png',
          width: 800,
          height: 600,
          url: '/api/v1/files/test.png',
          statusId: 'https://example.com/users/alice/statuses/123'
        }
      ]

      render(
        <MediaManagement
          used={1024}
          limit={10485760}
          medias={medias}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      const link = screen.getByText('View in post →')
      expect(link).toHaveAttribute(
        'href',
        '/@alice@example.com/https%3A%2F%2Fexample.com%2Fusers%2Falice%2Fstatuses%2F123'
      )
    })

    it('generates correct link for remote actor with different domain', () => {
      const medias = [
        {
          id: 'media-2',
          actorId: 'https://remote-instance.social/users/bob',
          bytes: 2048,
          mimeType: 'image/jpeg',
          width: 1024,
          height: 768,
          url: '/api/v1/files/test2.jpg',
          statusId: 'https://remote-instance.social/users/bob/statuses/456'
        }
      ]

      render(
        <MediaManagement
          used={2048}
          limit={10485760}
          medias={medias}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      const link = screen.getByText('View in post →')
      expect(link).toHaveAttribute(
        'href',
        '/@bob@remote-instance.social/https%3A%2F%2Fremote-instance.social%2Fusers%2Fbob%2Fstatuses%2F456'
      )
    })

    it('does not show link when statusId is undefined', () => {
      const medias = [
        {
          id: 'media-3',
          actorId: 'https://example.com/users/charlie',
          bytes: 512,
          mimeType: 'image/png',
          width: 400,
          height: 300,
          url: '/api/v1/files/test3.png'
        }
      ]

      render(
        <MediaManagement
          used={512}
          limit={10485760}
          medias={medias}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      const link = screen.queryByText('View in post →')
      expect(link).not.toBeInTheDocument()
    })
  })

  describe('media deletion', () => {
    it('calls deleteAccountMedia and removes item from list on confirm', async () => {
      const medias = [
        {
          id: 'media-to-delete',
          actorId: 'https://example.com/users/alice',
          bytes: 1024,
          mimeType: 'image/png',
          width: 800,
          height: 600,
          url: '/api/v1/files/test.png'
        }
      ]

      vi.mocked(deleteAccountMedia).mockResolvedValueOnce(true)

      render(
        <MediaManagement
          used={1024}
          limit={10485760}
          medias={medias}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      expect(screen.getByText('ID: media-to-delete')).toBeInTheDocument()

      // The row action is a quiet icon button; only the dialog's is red.
      const deleteTrigger = screen.getByRole('button', {
        name: 'Delete media media-to-delete'
      })
      expect(deleteTrigger).toHaveAttribute('data-variant', 'ghost')
      fireEvent.click(deleteTrigger)

      const dialog = screen.getByRole('dialog', { name: 'Delete this image?' })
      expect(deleteAccountMedia).not.toHaveBeenCalled()

      const confirmButton = within(dialog).getByRole('button', {
        name: 'Delete'
      })
      expect(confirmButton).toHaveAttribute('data-variant', 'destructive')
      fireEvent.click(confirmButton)

      expect(deleteAccountMedia).toHaveBeenCalledWith({
        mediaId: 'media-to-delete'
      })

      await waitFor(() => {
        expect(
          screen.queryByText('ID: media-to-delete')
        ).not.toBeInTheDocument()
      })
    })
  })

  describe('a failed deletion', () => {
    it('keeps the dialog open with the reason and the media listed', async () => {
      vi.mocked(deleteAccountMedia).mockRejectedValueOnce(
        new Error('Storage is offline')
      )
      render(
        <MediaManagement
          used={1024}
          limit={10485760}
          medias={[
            {
              id: 'kept',
              actorId: 'https://example.com/users/alice',
              bytes: 1024,
              mimeType: 'video/mp4',
              width: 800,
              height: 600,
              url: '/api/v1/files/test.mp4'
            }
          ]}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      fireEvent.click(screen.getByRole('button', { name: 'Delete media kept' }))
      const dialog = screen.getByRole('dialog', { name: 'Delete this video?' })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))

      expect(await within(dialog).findByRole('alert')).toHaveTextContent(
        'Storage is offline'
      )
    })
  })

  describe('storage meter', () => {
    it('captions the bar with used / limit first and the percent after it', () => {
      render(
        <MediaManagement
          used={524288}
          limit={1048576}
          medias={[]}
          currentPage={1}
          itemsPerPage={25}
          totalItems={0}
        />
      )

      const bar = screen.getByRole('progressbar', {
        name: 'Storage quota used'
      })
      // The caption row sits directly under the bar.
      const caption = bar.nextElementSibling as HTMLElement
      expect(caption.children).toHaveLength(2)
      expect(caption.children[0]).toHaveTextContent('512 KB / 1 MB')
      expect(caption.children[1]).toHaveTextContent('50.0%')
    })
  })
})
