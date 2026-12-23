/** @vitest-environment jsdom */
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
  publishHostedBlueskySpacesKey,
  reviewHostedBlueskySpacesKey
} from '@/lib/client'
import type {
  HostedBlueskyAccountState,
  HostedBlueskySpacesKeyReview
} from '@/lib/utils/blueskyHosted'

import { HostedBlueskyForm } from './HostedBlueskyForm'

vi.mock('@/lib/client', () => ({
  publishHostedBlueskySpacesKey: vi.fn(),
  reviewHostedBlueskySpacesKey: vi.fn(),
  getHostedBlueskyMoveOut: vi.fn(),
  getHostedBlueskyOAuthApps: vi.fn()
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

const state = (
  overrides: Partial<HostedBlueskyAccountState> = {}
): HostedBlueskyAccountState => ({
  available: true,
  pdsEnabled: true,
  pdsHostname: 'pds.example.com',
  rotationKeyConfigured: true,
  repo: {
    did: 'did:plc:abc123',
    handle: 'alice.pds.example.com',
    status: 'active',
    recoveryKeyDid: null
  },
  handleChoices: [{ handle: 'alice.pds.example.com', kind: 'pds' }],
  customHandleAllowed: false,
  movedTo: null,
  moveOut: null,
  clientSignIn: false,
  oauth: false,
  spacesKey: { publishedAt: null },
  ...overrides
})
const PUBLISHED = state({
  spacesKey: { publishedAt: Date.UTC(2026, 11, 20, 12) }
})

const review = ({
  checks,
  ...overrides
}: Partial<Omit<HostedBlueskySpacesKeyReview, 'checks'>> & {
  checks?: Partial<HostedBlueskySpacesKeyReview['checks']>
} = {}): HostedBlueskySpacesKeyReview => ({
  key: 'did:key:zDnaeSpacesKey',
  prev: 'bafyreiprev',
  alreadyPublished: false,
  ...overrides,
  checks: {
    canSign: true,
    hostedHere: true,
    unchanged: true,
    noOtherKey: true,
    ...checks
  }
})

const show = (initialState = state()) =>
  render(<HostedBlueskyForm initialState={initialState} linked={false} />)

const reviewButton = () =>
  screen.queryByRole('button', { name: 'Review the Spaces key' })

const openDialog = async () => {
  // jsdom does not focus on click; the dialog returns focus to this button.
  reviewButton()!.focus()
  fireEvent.click(reviewButton()!)
  return screen.findByRole('dialog')
}

const enterPassword = (dialog: HTMLElement, value = 'hunter2') =>
  fireEvent.change(within(dialog).getByLabelText('Current password'), {
    target: { value }
  })

const button = (dialog: HTMLElement, name: string) =>
  within(dialog).getByRole('button', { name })

describe('HostedBlueskySpacesKey', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(reviewHostedBlueskySpacesKey).mockResolvedValue(review())
    vi.mocked(publishHostedBlueskySpacesKey).mockResolvedValue(PUBLISHED)
  })

  it.each<[string, Partial<HostedBlueskyAccountState>]>([
    ['Spaces is off for the account', { spacesKey: null }],
    [
      'the account is off',
      { repo: { ...state().repo!, status: 'deactivated' } }
    ],
    ['hosting is limited', { available: false }],
    ['the account moved away', { movedTo: 'pds.other.example' }]
  ])('shows no row when %s', (_name, overrides) => {
    show(state(overrides))
    expect(screen.queryByText('Spaces key')).not.toBeInTheDocument()
    expect(reviewHostedBlueskySpacesKey).not.toHaveBeenCalled()
  })

  it('shows a key not published yet, and asks for nothing until Review', () => {
    show()
    expect(screen.getByText('Spaces key')).toBeInTheDocument()
    expect(screen.getByText('Not published')).toBeInTheDocument()
    expect(reviewButton()).toBeEnabled()
    expect(reviewHostedBlueskySpacesKey).not.toHaveBeenCalled()
  })

  it('shows a published key with its date and no way to take it back', () => {
    show(PUBLISHED)
    expect(screen.getByText('Published')).toBeInTheDocument()
    expect(screen.getByText(/2026/)).toBeInTheDocument()
    expect(reviewButton()).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /unpublish/i })
    ).not.toBeInTheDocument()
  })

  it('shows the exact change and the checks, then publishes after the password', async () => {
    show()
    const dialog = await openDialog()

    expect(dialog).toHaveAccessibleName('Publish the Spaces key?')
    expect(dialog).toHaveAccessibleDescription(
      'This adds one key to your account’s public identity record. The record keeps every change for good.'
    )
    expect(
      await within(dialog).findByText('atproto_kem: did:key:zDnaeSpacesKey')
    ).toBeInTheDocument()
    expect(
      within(dialog)
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual([
      'This server can sign changes to the account.',
      'The account still lives on this server.',
      'Nobody else changed it in the last 72 hours.'
    ])
    expect(button(dialog, 'Publish key')).toBeDisabled()

    enterPassword(dialog)
    fireEvent.click(button(dialog, 'Publish key'))

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    )
    expect(publishHostedBlueskySpacesKey).toHaveBeenCalledExactlyOnceWith({
      reviewedPrev: 'bafyreiprev',
      currentPassword: 'hunter2'
    })
    expect(screen.getByText('Published')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(
      'Spaces key published.'
    )
    // The Review button is gone, so focus stays on the row.
    expect(screen.getByText('Published').parentElement).toHaveFocus()
  })

  it('offers no Publish while the review runs', async () => {
    vi.mocked(reviewHostedBlueskySpacesKey).mockReturnValue(
      new Promise(() => {})
    )
    show()
    const dialog = await openDialog()

    expect(within(dialog).getByRole('status')).toHaveTextContent(
      'Checking the account'
    )
    enterPassword(dialog)
    expect(button(dialog, 'Publish key')).toBeDisabled()
    fireEvent.submit(dialog.querySelector('form')!)
    expect(publishHostedBlueskySpacesKey).not.toHaveBeenCalled()
  })

  it.each<
    [keyof HostedBlueskySpacesKeyReview['checks'], string, string, boolean?]
  >([
    [
      'canSign',
      'This server can’t sign changes to the account.',
      'Its key was taken out of the identity record.'
    ],
    [
      'hostedHere',
      'The identity record names another server or signing key.',
      'The account may have been moved away.'
    ],
    [
      'unchanged',
      'Someone else changed it in the last 72 hours.',
      'Review it again 72 hours after that change.'
    ],
    // The published key itself is changed by someone else since.
    [
      'unchanged',
      'Someone else changed it in the last 72 hours.',
      'Review it again 72 hours after that change.',
      true
    ],
    [
      'noOtherKey',
      'The account already has another Spaces key.',
      'This server never replaces one it didn’t publish.'
    ]
  ])(
    'only offers Close when %s fails',
    async (name, failed, advice, alreadyPublished = false) => {
      vi.mocked(reviewHostedBlueskySpacesKey).mockResolvedValue(
        review({ alreadyPublished, checks: { [name]: false } })
      )
      show()
      const dialog = await openDialog()

      expect(await within(dialog).findByRole('alert')).toHaveTextContent(
        `The key can’t be published now${advice}`
      )
      expect(within(dialog).getByText(failed)).toBeInTheDocument()
      expect(
        within(dialog).queryByLabelText('Current password')
      ).not.toBeInTheDocument()
      expect(within(dialog).queryByText(/atproto_kem:/)).not.toBeInTheDocument()
      expect(
        within(dialog)
          .getAllByRole('button')
          .map((item) => item.textContent)
      ).toEqual(['Close'])
    }
  )

  it('shows why a review failed, and reviews again when reopened', async () => {
    vi.mocked(reviewHostedBlueskySpacesKey).mockRejectedValueOnce(
      new Error('The directory did not answer.')
    )
    show()
    const dialog = await openDialog()
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'The directory did not answer.'
    )
    expect(
      within(dialog).queryByRole('button', { name: 'Publish key' })
    ).not.toBeInTheDocument()
    fireEvent.click(button(dialog, 'Close'))
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    )

    const again = await openDialog()
    expect(await within(again).findByText(/atproto_kem:/)).toBeInTheDocument()
    expect(within(again).queryByRole('alert')).not.toBeInTheDocument()
  })

  it('finishes a key the record already has', async () => {
    vi.mocked(reviewHostedBlueskySpacesKey).mockResolvedValue(
      review({ alreadyPublished: true })
    )
    show()
    const dialog = await openDialog()
    await waitFor(() =>
      expect(dialog).toHaveAccessibleName('Finish publishing the Spaces key?')
    )
    expect(within(dialog).getByText('What was added')).toBeInTheDocument()
    enterPassword(dialog)
    fireEvent.click(button(dialog, 'Finish'))
    expect(await screen.findByText('Published')).toBeInTheDocument()
  })

  it('keeps the dialog open with the error when publishing fails, and lets it be tried again', async () => {
    vi.mocked(publishHostedBlueskySpacesKey).mockRejectedValueOnce(
      new Error('Current password is incorrect.')
    )
    show()
    const dialog = await openDialog()
    await within(dialog).findByText(/atproto_kem:/)
    enterPassword(dialog, 'wrong')
    fireEvent.click(button(dialog, 'Publish key'))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Current password is incorrect.'
    )
    enterPassword(dialog)
    fireEvent.click(button(dialog, 'Publish key'))
    expect(await screen.findByText('Published')).toBeInTheDocument()
    expect(publishHostedBlueskySpacesKey).toHaveBeenCalledTimes(2)
  })

  it('stays open and sends once while publishing', async () => {
    let finish!: (next: HostedBlueskyAccountState) => void
    vi.mocked(publishHostedBlueskySpacesKey).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      })
    )
    show()
    const dialog = await openDialog()
    await within(dialog).findByText(/atproto_kem:/)
    enterPassword(dialog)
    fireEvent.click(button(dialog, 'Publish key'))

    expect(button(dialog, 'Publishing…')).toBeDisabled()
    expect(button(dialog, 'Cancel')).toBeDisabled()
    fireEvent.submit(dialog.querySelector('form')!)
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(publishHostedBlueskySpacesKey).toHaveBeenCalledTimes(1)

    await act(async () => finish(PUBLISHED))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('closes with Escape, gives focus back and forgets the password', async () => {
    show()
    const dialog = await openDialog()
    await within(dialog).findByText(/atproto_kem:/)
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
    enterPassword(dialog)
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    )
    await waitFor(() => expect(reviewButton()).toHaveFocus())
    expect(publishHostedBlueskySpacesKey).not.toHaveBeenCalled()

    const again = await openDialog()
    expect(within(again).getByLabelText('Current password')).toHaveValue('')
  })

  it('drops the late answer of a dialog that was closed', async () => {
    const answers: ((value: HostedBlueskySpacesKeyReview) => void)[] = []
    vi.mocked(reviewHostedBlueskySpacesKey).mockImplementation(
      () => new Promise((resolve) => answers.push(resolve))
    )
    show()
    fireEvent.click(button(await openDialog(), 'Cancel'))
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    )
    const dialog = await openDialog()
    await act(async () => answers[0](review({ key: 'did:key:zDnaeOld' })))
    expect(within(dialog).queryByText(/zDnaeOld/)).not.toBeInTheDocument()
    await act(async () => answers[1](review()))
    expect(within(dialog).getByText(/zDnaeSpacesKey/)).toBeInTheDocument()
  })
})
