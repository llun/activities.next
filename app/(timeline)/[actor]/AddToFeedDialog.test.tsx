/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ComponentProps } from 'react'

import {
  addListAccounts,
  getAccountLists,
  getLists,
  removeListAccounts
} from '@/lib/client'
import type { ListEntity } from '@/lib/types/mastodon/list'

import { AddToFeedDialog } from './AddToFeedDialog'

const refresh = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))

vi.mock('@/lib/client', () => ({
  addListAccounts: vi.fn(),
  getAccountLists: vi.fn(),
  getLists: vi.fn(),
  removeListAccounts: vi.fn()
}))

const feed = (id: string, exclusive = false): ListEntity => ({
  id,
  title: `Feed ${id}`,
  replies_policy: 'list',
  exclusive
})

const renderDialog = (
  props: Partial<ComponentProps<typeof AddToFeedDialog>> = {}
) => {
  const onOpenChange = vi.fn()
  const onSaved = vi.fn()
  render(
    <AddToFeedDialog
      open
      onOpenChange={onOpenChange}
      accountId="account-1"
      actorName="Mira Okafor"
      followState="following"
      onSaved={onSaved}
      {...props}
    />
  )
  return { onOpenChange, onSaved }
}

const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }))

describe('AddToFeedDialog', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(getLists).mockResolvedValue([feed('a'), feed('b', true)])
    vi.mocked(getAccountLists).mockResolvedValue([feed('a')])
    vi.mocked(addListAccounts).mockResolvedValue(true)
    vi.mocked(removeListAccounts).mockResolvedValue(true)
  })

  it('ticks the feeds that hold the account and saves only what changed', async () => {
    const { onOpenChange, onSaved } = renderDialog()
    const holding = await screen.findByRole('checkbox', { name: 'Feed a' })
    const other = screen.getByRole('checkbox', { name: 'Feed b' })
    expect(getAccountLists).toHaveBeenCalledWith('account-1')
    expect(holding).toBeChecked()
    expect(other).not.toBeChecked()
    expect(other).toHaveAccessibleDescription(
      'Hides its members’ posts from Timeline'
    )
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()

    fireEvent.click(other)
    save()

    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(addListAccounts).toHaveBeenCalledExactlyOnceWith({
      listId: 'b',
      accountIds: ['account-1']
    })
    expect(removeListAccounts).not.toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(refresh).toHaveBeenCalled()
  })

  it('takes the account out of a feed again', async () => {
    const { onSaved } = renderDialog()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Feed a' }))
    save()
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(removeListAccounts).toHaveBeenCalledExactlyOnceWith({
      listId: 'a',
      accountIds: ['account-1']
    })
  })

  it('names the feed that was refused and retries that one alone', async () => {
    vi.mocked(addListAccounts).mockRejectedValueOnce(new Error('offline'))
    const { onOpenChange, onSaved } = renderDialog()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Feed a' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Feed b' }))
    save()

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not change Feed b. Please try again.'
    )
    expect(onOpenChange).not.toHaveBeenCalled()

    save()
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(removeListAccounts).toHaveBeenCalledTimes(1)
    expect(addListAccounts).toHaveBeenCalledTimes(2)
  })

  it('says to follow first, and asks for nothing', () => {
    renderDialog({ followState: 'none' })
    expect(
      screen.getByText(
        'Follow Mira Okafor first. A custom feed only takes accounts you follow.'
      )
    ).toBeInTheDocument()
    expect(getLists).not.toHaveBeenCalled()
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  })

  it('says when the posts of a requested account appear', async () => {
    renderDialog({ followState: 'requested' })
    expect(
      screen.getByText(/once your follow request is accepted/)
    ).toBeInTheDocument()
    expect(await screen.findAllByRole('checkbox')).toHaveLength(2)
  })

  it('offers a new custom feed when there is none', async () => {
    vi.mocked(getLists).mockResolvedValue([])
    vi.mocked(getAccountLists).mockResolvedValue([])
    renderDialog()
    expect(
      await screen.findByRole('link', { name: 'New custom feed' })
    ).toHaveAttribute('href', '/feeds/new')
  })

  it('loads again after a failure', async () => {
    vi.mocked(getLists).mockRejectedValueOnce(new Error('offline'))
    renderDialog()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t load your custom feeds'
    )
    fireEvent.click(screen.getByRole('button', { name: /try again|retry/i }))
    expect(await screen.findAllByRole('checkbox')).toHaveLength(2)
  })
})
