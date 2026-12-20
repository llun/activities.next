/** @vitest-environment jsdom */
import '@testing-library/jest-dom'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'

import {
  checkBlueskyHandle,
  linkBlueskyAppPassword,
  setBlueskyCrosspostByDefault,
  setBlueskyInstanceHandle,
  startBlueskySignIn,
  unlinkBlueskyAccount
} from '@/lib/client'
import {
  resetBlueskyAccountStore,
  setLinkedBlueskyAccount,
  useLinkedBlueskyAccount
} from '@/lib/components/bluesky/blueskyAccountStore'
import type {
  BlueskyAccountState,
  BlueskyLinkedAccount
} from '@/lib/utils/blueskyAccount'

import { BlueskyAccountForm } from './BlueskyAccountForm'

vi.mock('@/lib/client', () => ({
  checkBlueskyHandle: vi.fn(),
  linkBlueskyAppPassword: vi.fn(),
  setBlueskyCrosspostByDefault: vi.fn(),
  setBlueskyInstanceHandle: vi.fn(),
  startBlueskySignIn: vi.fn(),
  unlinkBlueskyAccount: vi.fn()
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

const account: BlueskyLinkedAccount = {
  did: 'did:plc:abc123',
  handle: 'alice.example.com',
  pdsUrl: 'https://pds.example.net',
  authType: 'oauth',
  domainHandle: true,
  sessionActive: true,
  oldSignIn: false,
  missingModeration: false,
  moderationAllowed: true,
  lastSyncedAt: null,
  homePaused: false,
  syncError: null,
  crosspostByDefault: true
}

const unlinkedState: BlueskyAccountState = {
  oauthAvailable: true,
  account: null,
  instanceHandle: null
}

const linkedState = (
  overrides: Partial<BlueskyLinkedAccount> = {},
  state: Partial<BlueskyAccountState> = {}
): BlueskyAccountState => ({
  oauthAvailable: true,
  account: { ...account, ...overrides },
  instanceHandle: null,
  ...state
})

const show = (state: BlueskyAccountState, callbackResult?: string | null) =>
  render(
    <BlueskyAccountForm
      initialState={state}
      callbackResult={callbackResult ?? null}
    />
  )

describe('BlueskyAccountForm', () => {
  const originalLocation = window.location
  let assign: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.resetAllMocks()
    assign = vi.fn()
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, assign }
    })
  })

  afterEach(() => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation
    })
  })

  it('starts Bluesky sign-in and opens the returned URL', async () => {
    vi.mocked(startBlueskySignIn).mockResolvedValue(
      'https://bsky.social/oauth/authorize?request=abc'
    )
    show(unlinkedState)
    fireEvent.change(screen.getByLabelText('Handle'), {
      target: { value: 'alice.example.com' }
    })
    const submit = screen.getByRole('button', { name: 'Sign in with Bluesky' })
    // The form's action sits in the box's footer, not beside the field.
    expect(submit.closest('[data-slot="frame-footer"]')).not.toBeNull()
    fireEvent.click(submit)
    await waitFor(() =>
      expect(startBlueskySignIn).toHaveBeenCalledWith('alice.example.com')
    )
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith(
        'https://bsky.social/oauth/authorize?request=abc'
      )
    )
  })

  it('links with an app password after switching away from sign-in', async () => {
    vi.mocked(linkBlueskyAppPassword).mockResolvedValue(linkedState())
    show(unlinkedState)
    fireEvent.click(
      screen.getByRole('button', { name: 'Use an app password instead' })
    )
    fireEvent.change(screen.getByLabelText('Handle'), {
      target: { value: 'alice.example.com' }
    })
    fireEvent.change(screen.getByLabelText('App password'), {
      target: { value: 'abcd-efgh-ijkl-mnop' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Link account' }))
    await waitFor(() =>
      expect(linkBlueskyAppPassword).toHaveBeenCalledWith(
        'alice.example.com',
        'abcd-efgh-ijkl-mnop'
      )
    )
  })

  it('shows the app password field straight away when OAuth is unavailable', () => {
    show({ ...unlinkedState, oauthAvailable: false })
    expect(screen.getByLabelText('App password')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Sign in with Bluesky' })
    ).not.toBeInTheDocument()
  })

  it('shows a rejected client call as an alert', async () => {
    vi.mocked(startBlueskySignIn).mockRejectedValue(
      new Error('Bluesky is unreachable.')
    )
    show(unlinkedState)
    fireEvent.change(screen.getByLabelText('Handle'), {
      target: { value: 'alice.example.com' }
    })
    fireEvent.click(
      screen.getByRole('button', { name: 'Sign in with Bluesky' })
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Bluesky is unreachable.'
    )
  })

  it('shows the DNS record for a domain handle and verifies it', async () => {
    vi.mocked(checkBlueskyHandle).mockResolvedValue({
      handle: 'alice.example.com',
      verified: true,
      dnsRecord: true
    })
    show(linkedState())
    expect(screen.getByText('_atproto.alice.example.com')).toBeInTheDocument()
    expect(screen.getByText('did=did:plc:abc123')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Check handle' }))
    await waitFor(() => expect(checkBlueskyHandle).toHaveBeenCalled())
    expect(await screen.findByText('Verified')).toBeInTheDocument()
  })

  it('hides the DNS record for a handle the PDS hands out', () => {
    show(linkedState({ domainHandle: false }))
    expect(
      screen.queryByText('_atproto.alice.example.com')
    ).not.toBeInTheDocument()
  })

  it('unlinks the account after confirmation', async () => {
    vi.mocked(unlinkBlueskyAccount).mockResolvedValue(unlinkedState)
    show(linkedState())
    fireEvent.click(screen.getByRole('button', { name: 'Unlink' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Unlink' }))
    await waitFor(() => expect(unlinkBlueskyAccount).toHaveBeenCalled())
  })

  it('says unlinking asks Bluesky to end this server’s access', () => {
    show(linkedState())
    fireEvent.click(screen.getByRole('button', { name: 'Unlink' }))
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('asks Bluesky to end this server’s access')
    expect(dialog).not.toHaveTextContent('app password')
  })

  it('says an app password can be deleted in Bluesky’s settings', () => {
    show(linkedState({ authType: 'app_password' }))
    fireEvent.click(screen.getByRole('button', { name: 'Unlink' }))
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'delete the app password you used in Bluesky’s settings'
    )
  })

  it('says Home sync is paused until Home is opened again', () => {
    show(linkedState({ homePaused: true }))
    expect(
      screen.getByText(
        'Paused: Home has not been opened here for a week. Opening Home catches up.'
      )
    ).toBeInTheDocument()
  })

  it('says nothing about a pause while Home is in use', () => {
    show(linkedState())
    expect(screen.queryByText(/^Paused:/)).not.toBeInTheDocument()
  })

  it('warns when Bluesky ended the stored session', () => {
    show(linkedState({ sessionActive: false }))
    expect(screen.getByText('Bluesky ended this session.')).toBeInTheDocument()
  })

  it('says when Home has not synced yet', () => {
    show(linkedState())
    expect(screen.getByText('Not synced yet')).toBeInTheDocument()
  })

  it('shows when Home last synced and why the latest sync failed', () => {
    const syncedAt = new Date(Date.now() - 3 * 60 * 1000).toISOString()
    show(
      linkedState({
        lastSyncedAt: syncedAt,
        syncError:
          'Bluesky refused the request (502). Trying again in a few minutes.'
      })
    )
    expect(screen.getByText('Last synced 3 minutes ago')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Bluesky refused the request (502). Trying again in a few minutes.'
      )
    ).toBeInTheDocument()
  })

  it('claims a free server handle', async () => {
    vi.mocked(setBlueskyInstanceHandle).mockResolvedValue(
      linkedState(
        {},
        { instanceHandle: { host: 'social.example', status: 'yours' } }
      )
    )
    show(
      linkedState(
        {},
        { instanceHandle: { host: 'social.example', status: 'free' } }
      )
    )
    fireEvent.click(screen.getByRole('button', { name: 'Use social.example' }))
    await waitFor(() =>
      expect(setBlueskyInstanceHandle).toHaveBeenCalledWith(true)
    )
  })

  it('says when another profile answers for the server handle', () => {
    show(
      linkedState(
        {},
        { instanceHandle: { host: 'social.example', status: 'taken' } }
      )
    )
    expect(
      screen.getByText('Another profile answers for social.example.')
    ).toBeInTheDocument()
  })

  it('lets go of a claim this profile can no longer hold', async () => {
    vi.mocked(setBlueskyInstanceHandle).mockResolvedValue(linkedState())
    show(
      linkedState(
        {},
        { instanceHandle: { host: 'social.example', status: 'inactive' } }
      )
    )
    expect(
      screen.getByText(/Your claim on social.example is not in use/)
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Let it go' }))
    await waitFor(() =>
      expect(setBlueskyInstanceHandle).toHaveBeenCalledWith(false)
    )
  })

  it('explains a claim a hosted account overrides and lets it go', async () => {
    vi.mocked(setBlueskyInstanceHandle).mockResolvedValue(linkedState())
    show(
      linkedState(
        {},
        { instanceHandle: { host: 'social.example', status: 'hosted' } }
      )
    )
    expect(
      screen.getByText(
        'A Bluesky account hosted on this server answers for this name.'
      )
    ).toBeInTheDocument()
    expect(
      screen.queryByText(/only an admin’s profile on that domain/)
    ).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Let it go' }))
    await waitFor(() =>
      expect(setBlueskyInstanceHandle).toHaveBeenCalledWith(false)
    )
  })

  describe('a hosted account', () => {
    const hostedState = (overrides: Partial<BlueskyLinkedAccount> = {}) =>
      linkedState(
        {
          authType: 'hosted',
          handle: 'alice.pds.example.com',
          pdsUrl: 'https://pds.example.com',
          domainHandle: false,
          crosspostByDefault: false,
          ...overrides
        },
        // Even a stale claim from the server is not shown for it.
        { instanceHandle: { host: 'example.com', status: 'free' } }
      )

    it('shows the handle read-only with a Hosted here badge and a pointer to the hosted card', () => {
      show(hostedState())
      expect(screen.getByText('alice.pds.example.com')).toBeInTheDocument()
      expect(screen.getByText('Hosted here')).toBeInTheDocument()
      expect(
        screen.getByText('Manage it under “Host my Bluesky account here”.')
      ).toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: 'Unlink' })
      ).not.toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: 'Check handle' })
      ).not.toBeInTheDocument()
      expect(screen.queryByText('Server handle')).not.toBeInTheDocument()
      expect(screen.queryByLabelText('App password')).not.toBeInTheDocument()
    })

    it('keeps the cross-post default and the sync status', async () => {
      vi.mocked(setBlueskyCrosspostByDefault).mockResolvedValue()
      show(
        hostedState({
          syncError: 'Bluesky ended this session.'
        })
      )
      expect(screen.getByText('Not synced yet')).toBeInTheDocument()
      expect(
        screen.getByText('Bluesky ended this session.')
      ).toBeInTheDocument()
      const toggle = screen.getByRole('switch', {
        name: 'Post to Bluesky by default'
      })
      expect(toggle).not.toBeChecked()
      fireEvent.click(toggle)
      await waitFor(() => expect(toggle).toBeChecked())
      expect(setBlueskyCrosspostByDefault).toHaveBeenCalledWith(true)
    })
  })

  it('shows the already-linked error from the callback', () => {
    show(unlinkedState, 'did_taken')
    expect(
      screen.getByText(
        'This Bluesky account is already linked to another profile on this server.'
      )
    ).toBeInTheDocument()
  })

  it('shows the insufficient-scope message from the callback', () => {
    show(unlinkedState, 'insufficient_scope')
    expect(
      screen.getByText(
        'Bluesky didn’t grant the access this server needs. Try again and allow it, or use an app password.'
      )
    ).toBeInTheDocument()
  })

  it('asks a link made by the old full-access sign-in to sign in again', async () => {
    vi.mocked(startBlueskySignIn).mockResolvedValue(
      'https://bsky.social/oauth/authorize?request=abc'
    )
    show(linkedState({ oldSignIn: true, sessionActive: false }))
    expect(screen.getByText('Sign in to Bluesky again')).toBeInTheDocument()
    expect(
      screen.getByText(
        'This link used an older Bluesky sign-in that no longer works here. Sign in once to keep posting and syncing with Bluesky.'
      )
    ).toBeInTheDocument()
    expect(
      screen.queryByText('Bluesky ended this session.')
    ).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }))
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith(
        'https://bsky.social/oauth/authorize?request=abc'
      )
    )
    expect(startBlueskySignIn).toHaveBeenCalledWith('did:plc:abc123')
  })

  it('says the session ended for an old sign-in when Bluesky sign-in is not set up here', () => {
    show(
      linkedState(
        { oldSignIn: true, sessionActive: false },
        { oauthAvailable: false }
      )
    )
    expect(screen.getByText('Bluesky ended this session.')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Sign in again' })
    ).not.toBeInTheDocument()
  })

  it('asks a link made before blocks and quote settings to sign in again', async () => {
    vi.mocked(startBlueskySignIn).mockResolvedValue(
      'https://bsky.social/oauth/authorize?request=relink'
    )
    show(linkedState({ missingModeration: true }))
    expect(screen.getByText('Sign in to Bluesky again')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Blocks, mutes, reports and quote settings can now reach Bluesky. Sign in once to allow them; until then they stay here only.'
      )
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }))
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith(
        'https://bsky.social/oauth/authorize?request=relink'
      )
    )
    expect(startBlueskySignIn).toHaveBeenCalledWith('did:plc:abc123')
  })

  it('does not ask to sign in again for blocks when nothing is missing, sign-in is off or the session ended', () => {
    show(linkedState({ missingModeration: false }))
    expect(
      screen.queryByText('Sign in to Bluesky again')
    ).not.toBeInTheDocument()
    show(linkedState({ missingModeration: true }, { oauthAvailable: false }))
    expect(
      screen.queryByText('Sign in to Bluesky again')
    ).not.toBeInTheDocument()
    show(linkedState({ missingModeration: true, sessionActive: false }))
    expect(
      screen.queryByText('Sign in to Bluesky again')
    ).not.toBeInTheDocument()
    expect(screen.getByText('Bluesky ended this session.')).toBeInTheDocument()
  })

  describe('Post to Bluesky by default', () => {
    const ACTOR = 'https://activities.local/users/alice'
    // Reads the store the way an open composer does.
    const ComposerDefault = () => {
      const linked = useLinkedBlueskyAccount(ACTOR)
      return <p>composer default: {String(linked?.crosspostByDefault)}</p>
    }
    const switchRow = () =>
      screen.getByRole('switch', { name: 'Post to Bluesky by default' })

    beforeEach(() => {
      setLinkedBlueskyAccount(ACTOR, account)
    })
    afterEach(() => {
      resetBlueskyAccountStore()
    })

    it('turns the default off and open composers follow it', async () => {
      vi.mocked(setBlueskyCrosspostByDefault).mockResolvedValue()
      render(
        <>
          <BlueskyAccountForm initialState={linkedState()} />
          <ComposerDefault />
        </>
      )
      expect(switchRow()).toBeChecked()
      expect(switchRow()).toHaveAccessibleDescription(
        'New public posts also go to your Bluesky account. You can turn it off for one post in the post box.'
      )

      fireEvent.click(switchRow())
      await waitFor(() => expect(switchRow()).not.toBeChecked())
      expect(setBlueskyCrosspostByDefault).toHaveBeenCalledWith(false)
      expect(screen.getByText('composer default: false')).toBeInTheDocument()
    })

    it('keeps the switch and shows an alert when saving fails', async () => {
      vi.mocked(setBlueskyCrosspostByDefault).mockRejectedValue(
        new Error('Unable to update the Bluesky setting.')
      )
      render(
        <>
          <BlueskyAccountForm
            initialState={linkedState({ crosspostByDefault: false })}
          />
          <ComposerDefault />
        </>
      )
      expect(switchRow()).not.toBeChecked()

      fireEvent.click(switchRow())
      expect(
        await screen.findByText('Unable to update the Bluesky setting.')
      ).toBeInTheDocument()
      expect(switchRow()).not.toBeChecked()
      expect(screen.getByText('composer default: true')).toBeInTheDocument()
    })
  })
})
