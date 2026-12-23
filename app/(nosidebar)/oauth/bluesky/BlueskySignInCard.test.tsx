/** @vitest-environment jsdom */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import { answerHostedBlueskyOAuthRequest } from '@/lib/client'

import { BlueskySignInCard, type BlueskySignInView } from './BlueskySignInCard'

vi.mock('@/lib/client', () => ({ answerHostedBlueskyOAuthRequest: vi.fn() }))

const REQUEST_URI = 'urn:ietf:params:oauth:request_uri:req-1'
const alice = {
  did: 'did:plc:alice',
  handle: 'alice.pds.example',
  name: 'Alice'
}
const bob = { did: 'did:plc:bob', handle: 'bob.pds.example', name: 'Bob' }

const view = (
  overrides: Partial<BlueskySignInView> = {}
): BlueskySignInView => ({
  client: { name: 'Skeet', host: 'skeet.example' },
  scopes: ['atproto', 'transition:generic'],
  accounts: [alice],
  autoApprove: false,
  ...overrides
})

const show = (v: BlueskySignInView, navigate = vi.fn()) => {
  render(
    <BlueskySignInCard requestUri={REQUEST_URI} view={v} navigate={navigate} />
  )
  return navigate
}

describe('BlueskySignInCard', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(answerHostedBlueskyOAuthRequest).mockResolvedValue(
      'https://skeet.example/callback?code=x'
    )
  })

  it('shows the app, its host, the warning and the plain-words list without any image', () => {
    const { container } = render(
      <BlueskySignInCard requestUri={REQUEST_URI} view={view()} />
    )
    expect(
      screen.getByRole('heading', { name: 'Sign in to Skeet' })
    ).toBeInTheDocument()
    expect(screen.getByText(/skeet\.example/)).toBeInTheDocument()
    expect(screen.getByText('Only allow apps you trust.')).toBeInTheDocument()
    expect(screen.getByText('Alice')).toBeInTheDocument()
    expect(screen.getByText(/Post, reply, like/)).toBeInTheDocument()
    expect(
      screen.getByText(/can't read or send direct messages/)
    ).toBeInTheDocument()
    expect(container.querySelector('img')).toBeNull()
    expect(screen.queryByRole('radio')).not.toBeInTheDocument()
  })

  it('names a space type by its title with its NSID under it, or by its NSID alone', () => {
    show(
      view({
        scopes: [
          'atproto',
          'space:com.example.bookmarks?collection=com.example.bookmark&manage=create',
          'space:com.example.notitle?collection=com.example.note'
        ],
        spaceTitles: { 'com.example.bookmarks': 'Bookmarks' }
      })
    )
    const items = screen
      .getAllByRole('listitem')
      .map((item) => item.textContent)
    expect(items).toEqual([
      'Read and change your private Bookmarks datacom.example.bookmarks',
      "Read other members' Bookmarks data in your own spacescom.example.bookmarks",
      'Create your own Bookmarks spacescom.example.bookmarks',
      'Choose who else can read and write in your own Bookmarks spaces, even everyone, or leave that choice to another servicecom.example.bookmarks',
      'Read and change your private com.example.notitle data',
      "Read other members' com.example.notitle data in your own spaces"
    ])
    // The NSID is the muted line under the title, not part of it.
    const [nsid] = screen.getAllByText('com.example.bookmarks')
    expect(nsid).toHaveClass('text-muted-foreground', 'text-xs')
    expect(screen.queryByText('Know which Bluesky account is yours')).toBeNull()
  })

  it('names the authority of another space, and the picked account’s own spaces as its own', () => {
    show(
      view({
        accounts: [alice, bob],
        scopes: [
          'atproto',
          `space:com.example.bookmarks?authority=${bob.did}&action=read_self`,
          'space:com.example.bookmarks?authority=did:plc:club&action=read'
        ],
        spaceTitles: { 'com.example.bookmarks': 'Bookmarks' },
        spaceAuthorities: { 'did:plc:club': 'club.example' }
      })
    )
    const items = () =>
      screen.getAllByRole('listitem').map((item) => item.textContent)
    const club = [
      'Read your Bookmarks data in spaces run by club.examplecom.example.bookmarks',
      "Read other members' Bookmarks data in spaces run by club.examplecom.example.bookmarks"
    ]
    expect(items()).toEqual([
      `Read your Bookmarks data in spaces run by ${bob.did}com.example.bookmarks`,
      ...club
    ])
    fireEvent.click(screen.getAllByRole('radio')[1])
    expect(items()).toEqual([
      ...club,
      'Read your private Bookmarks datacom.example.bookmarks'
    ])
  })

  it('allows with the only account’s did and navigates to the answer', async () => {
    const navigate = show(view())
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }))
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith(
        'https://skeet.example/callback?code=x'
      )
    )
    expect(answerHostedBlueskyOAuthRequest).toHaveBeenCalledWith({
      requestUri: REQUEST_URI,
      decision: 'allow',
      did: 'did:plc:alice'
    })
  })

  it('selects the first account and sends the picked one', async () => {
    show(view({ accounts: [alice, bob] }))
    const radios = screen.getAllByRole('radio')
    expect(radios).toHaveLength(2)
    expect(radios[0]).toBeChecked()
    fireEvent.click(radios[1])
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }))
    await waitFor(() =>
      expect(answerHostedBlueskyOAuthRequest).toHaveBeenCalledWith({
        requestUri: REQUEST_URI,
        decision: 'allow',
        did: 'did:plc:bob'
      })
    )
  })

  it('denies without a did', async () => {
    const navigate = show(view())
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }))
    await waitFor(() => expect(navigate).toHaveBeenCalled())
    expect(answerHostedBlueskyOAuthRequest).toHaveBeenCalledWith({
      requestUri: REQUEST_URI,
      decision: 'deny'
    })
  })

  it('explains an account-less visitor and lets them go back as a deny', async () => {
    const navigate = show(view({ accounts: [] }))
    expect(
      screen.getByText(/don't have an active Bluesky account/)
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: /Other networks/ })
    ).toHaveAttribute('href', '/settings/networks')
    expect(
      screen.queryByRole('button', { name: 'Allow' })
    ).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back to Skeet' }))
    await waitFor(() => expect(navigate).toHaveBeenCalled())
    expect(answerHostedBlueskyOAuthRequest).toHaveBeenCalledWith({
      requestUri: REQUEST_URI,
      decision: 'deny'
    })
  })

  it('shows a failed answer and lets the visitor retry', async () => {
    vi.mocked(answerHostedBlueskyOAuthRequest).mockRejectedValueOnce(
      new Error('That request expired.')
    )
    const navigate = show(view())
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }))
    expect(await screen.findByText('That request expired.')).toBeInTheDocument()
    expect(navigate).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled()
  })

  it('auto-approves once with one account and skips the screen', async () => {
    const navigate = show(view({ autoApprove: true }))
    expect(
      screen.queryByRole('button', { name: 'Allow' })
    ).not.toBeInTheDocument()
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1))
    expect(answerHostedBlueskyOAuthRequest).toHaveBeenCalledTimes(1)
    expect(answerHostedBlueskyOAuthRequest).toHaveBeenCalledWith({
      requestUri: REQUEST_URI,
      decision: 'allow',
      did: 'did:plc:alice'
    })
  })

  it('does not auto-approve with several accounts', () => {
    show(view({ autoApprove: true, accounts: [alice, bob] }))
    expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument()
    expect(answerHostedBlueskyOAuthRequest).not.toHaveBeenCalled()
  })
})
