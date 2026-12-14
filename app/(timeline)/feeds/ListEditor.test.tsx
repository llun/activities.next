/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'

import {
  addListAccounts,
  createList,
  deleteList,
  removeListAccounts,
  updateList
} from '@/lib/client'
import { createDeferred } from '@/lib/testing/deferred'
import { ListEntity } from '@/lib/types/mastodon/list'

import { ListEditor, ListMember } from './ListEditor'

vi.mock('@/lib/client', () => ({
  addListAccounts: vi.fn(),
  createList: vi.fn(),
  deleteList: vi.fn(),
  removeListAccounts: vi.fn(),
  updateList: vi.fn()
}))

const mockPush = vi.fn()
const mockRefresh = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, refresh: mockRefresh })
}))

const list: ListEntity = {
  id: 'list-1',
  title: 'Running club',
  replies_policy: 'list',
  exclusive: false
}

const member: ListMember = {
  id: 'https://activities.local/users/rin',
  name: 'Rin',
  handle: 'rin@fosstodon.org'
}

const suggestion: ListMember = {
  id: 'https://activities.local/users/ben',
  name: 'Ben Carter',
  handle: 'ben@llun.social'
}

const owner: ListMember = {
  id: 'https://activities.local/users/me',
  name: 'Mai Owner',
  handle: 'me@activities.local'
}

describe('ListEditor', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(createList as jest.Mock).mockResolvedValue({ ...list, id: 'new-list' })
    ;(updateList as jest.Mock).mockResolvedValue(list)
    ;(addListAccounts as jest.Mock).mockResolvedValue(true)
    ;(removeListAccounts as jest.Mock).mockResolvedValue(true)
    ;(deleteList as jest.Mock).mockResolvedValue(true)
  })

  it('creates a list and routes to its member editor', async () => {
    render(<ListEditor mode="create" />)

    fireEvent.change(screen.getByLabelText('Feed name'), {
      target: { value: 'New crew' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create feed' }))

    await waitFor(() =>
      expect(createList).toHaveBeenCalledWith({
        title: 'New crew',
        repliesPolicy: 'list',
        exclusive: false
      })
    )
    expect(mockPush).toHaveBeenCalledWith('/feeds/new-list/edit')
  })

  it('shows an inline error and re-enables save when create rejects', async () => {
    ;(createList as jest.Mock).mockRejectedValue(new Error('offline'))
    render(<ListEditor mode="create" />)

    fireEvent.change(screen.getByLabelText('Feed name'), {
      target: { value: 'New crew' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create feed' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not create the feed. Please try again.'
    )
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Create feed' })
      ).not.toBeDisabled()
    )
    expect(mockPush).not.toHaveBeenCalled()
  })

  it('keeps Create feed off, and says why, until the feed has a name', () => {
    render(<ListEditor mode="create" />)

    expect(screen.getByRole('button', { name: 'Create feed' })).toBeDisabled()
    expect(screen.getByText('Name the feed to create it.')).toBeInTheDocument()
    // A new feed has nothing saved, so nothing is "unsaved".
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Feed name'), {
      target: { value: 'New crew' }
    })
    expect(screen.getByRole('button', { name: 'Create feed' })).toBeEnabled()
  })

  it('goes back to Custom feeds from a new feed and to the feed from its editor', () => {
    const { unmount } = render(<ListEditor mode="create" />)
    expect(
      screen.getAllByRole('link', { name: 'Back to custom feeds' })[0]
    ).toHaveAttribute('href', '/feeds')
    unmount()

    render(<ListEditor mode="edit" list={list} initialMembers={[]} />)
    expect(
      screen.getAllByRole('link', { name: `Back to ${list.title}` })[0]
    ).toHaveAttribute('href', `/feeds/${list.id}`)
  })

  it('does not render the members section in create mode', () => {
    render(<ListEditor mode="create" />)
    expect(screen.queryByText('Members')).not.toBeInTheDocument()
  })

  it('adds a suggested account to the list via search dropdown', async () => {
    render(
      <ListEditor
        mode="edit"
        list={list}
        initialMembers={[]}
        followingSuggestions={[suggestion]}
      />
    )

    const searchInput = screen.getByLabelText('Search accounts you follow')
    fireEvent.change(searchInput, { target: { value: 'Ben' } })

    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    await waitFor(() =>
      expect(addListAccounts).toHaveBeenCalledWith({
        listId: 'list-1',
        accountIds: [suggestion.id]
      })
    )
    // The added account moves into the member list, search is cleared, and dropdown is closed.
    await waitFor(() =>
      expect(screen.getByText('1 in this feed')).toBeInTheDocument()
    )
    expect(searchInput).toHaveValue('')
    expect(
      screen.queryByRole('button', { name: 'Add' })
    ).not.toBeInTheDocument()
  })

  it('re-enables the Add button and shows an error when the request rejects', async () => {
    ;(addListAccounts as jest.Mock).mockRejectedValue(new Error('network down'))
    render(
      <ListEditor
        mode="edit"
        list={list}
        initialMembers={[]}
        followingSuggestions={[suggestion]}
      />
    )

    fireEvent.change(screen.getByLabelText('Search accounts you follow'), {
      target: { value: 'Ben' }
    })
    const addButton = screen.getByRole('button', { name: 'Add' })
    fireEvent.click(addButton)

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not add that account. Please try again.'
    )
    // The pending state must clear even though the request threw, so the row's
    // Add button is usable again rather than stuck disabled.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Add' })).not.toBeDisabled()
    )
  })

  it('limits suggestions in dropdown to 5 accounts', () => {
    const manySuggestions: ListMember[] = Array.from({ length: 8 }, (_, i) => ({
      id: `https://activities.local/users/user${i}`,
      name: `User ${i}`,
      handle: `user${i}@llun.social`
    }))

    render(
      <ListEditor
        mode="edit"
        list={list}
        initialMembers={[]}
        followingSuggestions={manySuggestions}
      />
    )

    fireEvent.change(screen.getByLabelText('Search accounts you follow'), {
      target: { value: 'User' }
    })

    const addButtons = screen.getAllByRole('button', { name: 'Add' })
    expect(addButtons).toHaveLength(5)
  })

  it.each(['@ben@llun.social', '@ben', '  @Ben@LLUN.social  '])(
    'matches a handle typed with a leading @ (%s)',
    (value) => {
      render(
        <ListEditor
          mode="edit"
          list={list}
          initialMembers={[]}
          followingSuggestions={[suggestion]}
        />
      )

      fireEvent.change(screen.getByLabelText('Search accounts you follow'), {
        target: { value }
      })

      expect(screen.getByRole('button', { name: 'Add' })).toBeInTheDocument()
      expect(
        screen.queryByText('No accounts match your search.')
      ).not.toBeInTheDocument()
    }
  )

  it('keeps the dropdown closed while only an @ is typed', () => {
    render(
      <ListEditor
        mode="edit"
        list={list}
        initialMembers={[]}
        followingSuggestions={[suggestion]}
      />
    )

    fireEvent.change(screen.getByLabelText('Search accounts you follow'), {
      target: { value: '@' }
    })

    expect(
      screen.queryByText('No accounts match your search.')
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Add' })
    ).not.toBeInTheDocument()
  })

  it('shows no accounts match message when query has no matches', () => {
    render(
      <ListEditor
        mode="edit"
        list={list}
        initialMembers={[]}
        followingSuggestions={[suggestion]}
      />
    )

    fireEvent.change(screen.getByLabelText('Search accounts you follow'), {
      target: { value: 'NonExistent' }
    })

    expect(
      screen.getByText('No accounts match your search.')
    ).toBeInTheDocument()
  })

  it('closes dropdown when pressing Escape', () => {
    render(
      <ListEditor
        mode="edit"
        list={list}
        initialMembers={[]}
        followingSuggestions={[suggestion]}
      />
    )

    const searchInput = screen.getByLabelText('Search accounts you follow')
    fireEvent.change(searchInput, { target: { value: 'Ben' } })
    expect(screen.getByRole('button', { name: 'Add' })).toBeInTheDocument()

    fireEvent.keyDown(searchInput, { key: 'Escape' })
    expect(
      screen.queryByRole('button', { name: 'Add' })
    ).not.toBeInTheDocument()
  })

  it('removes a member from the list right away', async () => {
    render(
      <ListEditor
        mode="edit"
        list={list}
        initialMembers={[member]}
        followingSuggestions={[]}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Remove Rin' }))

    await waitFor(() =>
      expect(removeListAccounts).toHaveBeenCalledWith({
        listId: 'list-1',
        accountIds: [member.id]
      })
    )
    await waitFor(() =>
      expect(screen.queryByText('1 in this feed')).not.toBeInTheDocument()
    )
  })

  it('lets the owner add themselves so the list shows their own posts', async () => {
    render(
      <ListEditor
        mode="edit"
        list={list}
        initialMembers={[]}
        followingSuggestions={[suggestion]}
        currentAccount={owner}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Add yourself' }))

    await waitFor(() =>
      expect(addListAccounts).toHaveBeenCalledWith({
        listId: 'list-1',
        accountIds: [owner.id]
      })
    )
    await waitFor(() =>
      expect(screen.getByText('1 in this feed')).toBeInTheDocument()
    )
    expect(screen.getByText('You')).toBeInTheDocument()
    // Enabled, not merely present: the owner's controls share one pending id,
    // so a pending flag left set would leave the swapped-in control dead.
    expect(
      screen.getByRole('button', { name: 'Remove yourself' })
    ).toBeEnabled()
    expect(
      screen.queryByRole('button', { name: 'Add yourself' })
    ).not.toBeInTheDocument()
  })

  it('does not offer to add the owner when they are already a member', () => {
    // The page builds the owner and each member entry separately, so the
    // editor has to match the owner by id, never by object identity.
    render(
      <ListEditor
        mode="edit"
        list={list}
        initialMembers={[{ ...owner }, member]}
        currentAccount={owner}
      />
    )

    expect(
      screen.queryByRole('button', { name: 'Add yourself' })
    ).not.toBeInTheDocument()
    expect(screen.getAllByText('You')).toHaveLength(1)
    expect(
      screen.getByRole('button', { name: 'Remove yourself' })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Remove Rin' })
    ).toBeInTheDocument()
  })

  it('disables Add yourself while the request is in flight', async () => {
    const request = createDeferred<boolean>()
    ;(addListAccounts as jest.Mock).mockReturnValue(request.promise)
    render(
      <ListEditor
        mode="edit"
        list={list}
        initialMembers={[]}
        currentAccount={owner}
      />
    )

    const addYourself = screen.getByRole('button', { name: 'Add yourself' })
    fireEvent.click(addYourself)
    expect(addYourself).toBeDisabled()
    fireEvent.click(addYourself)
    expect(addListAccounts).toHaveBeenCalledTimes(1)

    await act(async () => {
      request.resolve(true)
    })
    expect(screen.getByText('1 in this feed')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Add yourself' })
    ).not.toBeInTheDocument()
  })

  it('offers Add yourself again after the owner removes themselves', async () => {
    render(
      <ListEditor
        mode="edit"
        list={list}
        initialMembers={[{ ...owner }]}
        currentAccount={owner}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Remove yourself' }))

    await waitFor(() =>
      expect(removeListAccounts).toHaveBeenCalledWith({
        listId: 'list-1',
        accountIds: [owner.id]
      })
    )
    expect(
      await screen.findByRole('button', { name: 'Add yourself' })
    ).toBeEnabled()
    expect(screen.queryByText('You')).not.toBeInTheDocument()
  })

  it('keeps Save off until a setting changes, then saves and routes back to the list', async () => {
    render(<ListEditor mode="edit" list={list} initialMembers={[member]} />)

    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(screen.getByText('No unsaved changes')).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Hide members from Timeline'))
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(updateList).toHaveBeenCalledWith({
        listId: 'list-1',
        title: 'Running club',
        repliesPolicy: 'list',
        exclusive: true
      })
    )
    expect(mockPush).toHaveBeenCalledWith('/feeds/list-1')
  })

  it('saves the new name, reply policy and visibility setting of an existing list', async () => {
    render(<ListEditor mode="edit" list={list} initialMembers={[]} />)

    fireEvent.change(screen.getByLabelText('Feed name'), {
      target: { value: '  Trail crew  ' }
    })
    fireEvent.change(
      screen.getByLabelText('Include replies from feed members to'),
      {
        target: { value: 'none' }
      }
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(updateList).toHaveBeenCalledWith({
        listId: 'list-1',
        title: 'Trail crew',
        repliesPolicy: 'none',
        exclusive: false
      })
    )
    expect(mockPush).toHaveBeenCalledWith('/feeds/list-1')
  })

  it('shows the save error in the footer and lets the owner try again', async () => {
    ;(updateList as jest.Mock).mockResolvedValueOnce(null)
    render(<ListEditor mode="edit" list={list} initialMembers={[]} />)

    fireEvent.click(screen.getByLabelText('Hide members from Timeline'))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not save your changes. Please try again.'
    )
    expect(mockPush).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/feeds/list-1'))
  })

  it('leads Cancel back to the list being edited, or to the lists when creating', () => {
    const { unmount } = render(
      <ListEditor mode="edit" list={list} initialMembers={[]} />
    )
    expect(screen.getByRole('link', { name: 'Cancel' })).toHaveAttribute(
      'href',
      '/feeds/list-1'
    )
    unmount()

    render(<ListEditor mode="create" />)
    expect(screen.getByRole('link', { name: 'Cancel' })).toHaveAttribute(
      'href',
      '/feeds'
    )
  })

  it('turns Cancel off while the list saves, so leaving cannot race the request', async () => {
    const request = createDeferred<ListEntity | null>()
    ;(updateList as jest.Mock).mockReturnValue(request.promise)
    render(<ListEditor mode="edit" list={list} initialMembers={[]} />)

    fireEvent.click(screen.getByLabelText('Hide members from Timeline'))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(screen.queryByRole('link', { name: 'Cancel' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()

    await act(async () => request.resolve(null))
    expect(await screen.findByRole('link', { name: 'Cancel' })).toBeVisible()
  })

  it('says the list has no members yet, with a hint that fits what can be added', () => {
    const { unmount } = render(
      <ListEditor
        mode="edit"
        list={list}
        initialMembers={[]}
        followingSuggestions={[]}
      />
    )
    expect(screen.getByText('No members yet')).toBeInTheDocument()
    expect(
      screen.getByText('Follow some accounts to add them to this feed.')
    ).toBeInTheDocument()
    unmount()

    render(
      <ListEditor
        mode="edit"
        list={list}
        initialMembers={[]}
        followingSuggestions={[suggestion]}
      />
    )
    expect(
      screen.getByText(
        'This feed has no members yet. Use the search above to add accounts you follow.'
      )
    ).toBeInTheDocument()
  })

  describe('deleting the list', () => {
    afterEach(() => vi.restoreAllMocks())

    it('asks first, then deletes and returns to the lists', async () => {
      render(<ListEditor mode="edit" list={list} initialMembers={[]} />)

      fireEvent.click(screen.getByRole('button', { name: 'Delete feed' }))

      const dialog = screen.getByRole('dialog', {
        name: 'Delete feed “Running club”?'
      })
      expect(deleteList).not.toHaveBeenCalled()
      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Delete feed' })
      )
      await waitFor(() => expect(deleteList).toHaveBeenCalledWith('list-1'))
      await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/feeds'))
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('does nothing when the owner cancels', () => {
      render(<ListEditor mode="edit" list={list} initialMembers={[]} />)

      fireEvent.click(screen.getByRole('button', { name: 'Delete feed' }))
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

      expect(deleteList).not.toHaveBeenCalled()
    })

    it('reports a failed delete in the question and keeps it open', async () => {
      ;(deleteList as jest.Mock).mockResolvedValue(false)
      render(<ListEditor mode="edit" list={list} initialMembers={[]} />)

      fireEvent.click(screen.getByRole('button', { name: 'Delete feed' }))
      const dialog = screen.getByRole('dialog')
      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Delete feed' })
      )

      const alert = await within(dialog).findByRole('alert')
      expect(alert).toHaveTextContent(
        'Could not delete the feed. Please try again.'
      )
      // The danger zone is the Alert itself, not a row of a box.
      expect(
        screen.getByText('Delete this feed').closest('[data-slot=frame]')
      ).toBeNull()
      expect(mockPush).not.toHaveBeenCalled()
    })

    it('has no danger zone while creating', () => {
      render(<ListEditor mode="create" />)
      expect(
        screen.queryByRole('button', { name: 'Delete feed' })
      ).not.toBeInTheDocument()
    })
  })
})
