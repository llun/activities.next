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
          description: 'First photo',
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
          description: 'Second photo',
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

      expect(screen.getByText('First photo')).toBeInTheDocument()
      expect(screen.queryByText('Second photo')).not.toBeInTheDocument()
      // No database id in the row.
      expect(screen.queryByText(/ID: /)).not.toBeInTheDocument()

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
        expect(screen.getByText('Second photo')).toBeInTheDocument()
        expect(screen.queryByText('First photo')).not.toBeInTheDocument()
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

      const link = screen.getByRole('link', { name: 'View post' })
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

      const link = screen.getByRole('link', { name: 'View post' })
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

      expect(screen.queryByRole('link', { name: 'View post' })).toBeNull()
      expect(screen.getByText('Not used in a post')).toBeInTheDocument()
    })
  })

  describe('media deletion', () => {
    it('calls deleteAccountMedia and removes item from list on confirm', async () => {
      const medias = [
        {
          id: 'media-to-delete',
          description: 'A heron',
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

      expect(screen.getByText('A heron')).toBeInTheDocument()

      // The row action is a quiet icon button; only the dialog's is red.
      const deleteTrigger = screen.getByRole('button', {
        name: 'Delete image 1 of 1'
      })
      expect(deleteTrigger).toHaveAccessibleDescription(/^A heron/)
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
        expect(screen.queryByText('A heron')).not.toBeInTheDocument()
      })
    })
  })

  it('names each delete by its place in the list, so identical photos differ', () => {
    const photo = (id: string) => ({
      id,
      actorId: 'https://example.com/users/alice',
      bytes: 2_400_000,
      mimeType: 'image/jpeg',
      width: 4032,
      height: 3024,
      url: `/api/v1/files/${id}.jpg`
    })
    render(
      <MediaManagement
        used={1024}
        limit={10485760}
        medias={[photo('a'), photo('b')]}
        currentPage={2}
        itemsPerPage={25}
        totalItems={27}
      />
    )

    expect(
      screen.getByRole('button', { name: 'Delete image 26 of 27' })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Delete image 27 of 27' })
    ).toBeInTheDocument()
  })

  it('counts a delete in the names of the rows left', async () => {
    vi.mocked(deleteAccountMedia).mockResolvedValueOnce(true)
    const photo = (id: string) => ({
      id,
      actorId: 'https://example.com/users/alice',
      bytes: 1024,
      mimeType: 'image/jpeg',
      width: 800,
      height: 600,
      url: `/api/v1/files/${id}.jpg`
    })
    render(
      <MediaManagement
        used={2048}
        limit={10485760}
        medias={[photo('a'), photo('b')]}
        currentPage={1}
        itemsPerPage={25}
        totalItems={2}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Delete image 1 of 2' }))
    const dialog = screen.getByRole('dialog', { name: 'Delete this image?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))

    expect(
      await screen.findByRole('button', { name: 'Delete image 1 of 1' })
    ).toBeInTheDocument()
    expect(screen.getByText(/Showing 1–1 of 1$/)).toBeInTheDocument()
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

      // Its place in the list tells rows apart; size, upload date and post
      // come as its description.
      const deleteButton = screen.getByRole('button', {
        name: 'Delete video 1 of 1'
      })
      expect(deleteButton).toHaveAccessibleDescription(/Not used in a post/)
      fireEvent.click(deleteButton)
      const dialog = screen.getByRole('dialog', { name: 'Delete this video?' })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))

      expect(await within(dialog).findByRole('alert')).toHaveTextContent(
        'Storage is offline'
      )
    })
  })

  describe('row caption', () => {
    it('says when it was uploaded, in a square-edged tile', () => {
      const { container } = render(
        <MediaManagement
          used={1024}
          limit={10485760}
          medias={[
            {
              id: 'm',
              actorId: 'https://example.com/users/alice',
              bytes: 1024,
              mimeType: 'image/png',
              width: 800,
              height: 600,
              url: '/api/v1/files/m.png',
              uploadedAt: Date.parse('2026-12-01T12:00:00.000Z')
            }
          ]}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      expect(screen.getByText(/Uploaded/)).toHaveTextContent(
        'Uploaded 1 Dec 2026 · Not used in a post'
      )
      expect(container.querySelector('img')?.parentElement).toHaveClass(
        'rounded-none'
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
