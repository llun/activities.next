/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, within } from '@testing-library/react'

import { createReport, getInstanceRules } from '@/lib/client'
import {
  resetBlueskyAccountStore,
  setLinkedBlueskyAccount
} from '@/lib/components/bluesky/blueskyAccountStore'
import { createDeferred } from '@/lib/testing/deferred'
import type { Rule } from '@/lib/types/mastodon/rule'

import { ReportDialog } from './report-dialog'

// Radix measures a radio's hidden form input with a ResizeObserver, which jsdom
// lacks; the report dialog's radios sit inside a real <form>.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

vi.mock('@/lib/client/blueskyAccount', () => ({
  getBlueskyAccount: vi.fn()
}))

vi.mock('@/lib/client', () => ({
  createReport: vi.fn(),
  getInstanceRules: vi.fn()
}))

const targetActorId = 'https://remote.example/users/jasmine'
const statusId = 'https://remote.example/users/jasmine/statuses/post-9'

const rules: Rule[] = [
  { id: '1', text: 'Be kind', hint: 'No harassment or hate.' },
  { id: '2', text: 'No spam', hint: '' }
]

const renderDialog = (
  props: Partial<Parameters<typeof ReportDialog>[0]> = {}
) => {
  const onOpenChange = vi.fn()
  render(
    <ReportDialog
      open
      onOpenChange={onOpenChange}
      targetActorId={targetActorId}
      statusId={statusId}
      {...props}
    />
  )
  return { onOpenChange }
}

const submit = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Submit report' }))
  })
}

const pickViolation = async () => {
  await act(async () => {
    fireEvent.click(
      screen.getByRole('radio', { name: 'It violates server rules' })
    )
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  vi.mocked(getInstanceRules).mockResolvedValue(rules)
})

describe('ReportDialog', () => {
  it('reports with the picked category and a trimmed comment', async () => {
    vi.mocked(createReport).mockResolvedValue(true)
    renderDialog()

    fireEvent.click(screen.getByRole('radio', { name: "It's illegal" }))
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Additional comments' }),
      { target: { value: '  harassing me  ' } }
    )
    await submit()

    expect(createReport).toHaveBeenCalledWith({
      targetActorId,
      statusId,
      category: 'legal',
      comment: 'harassing me'
    })
    expect(getInstanceRules).not.toHaveBeenCalled()
  })

  it('omits the comment when it is only whitespace', async () => {
    vi.mocked(createReport).mockResolvedValue(true)
    renderDialog()

    fireEvent.change(
      screen.getByRole('textbox', { name: 'Additional comments' }),
      { target: { value: '   ' } }
    )
    await submit()

    expect(createReport).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'spam', comment: undefined })
    )
  })

  it('confirms in the dialog once the report is sent, then Done closes it', async () => {
    vi.mocked(createReport).mockResolvedValue(true)
    const { onOpenChange } = renderDialog()

    await submit()

    const dialog = screen.getByRole('dialog')
    expect(
      within(dialog).getByRole('heading', { name: 'Report sent' })
    ).toBeInTheDocument()
    expect(within(dialog).getByRole('status')).toHaveTextContent(
      'The moderators of your server will review it.'
    )
    expect(onOpenChange).not.toHaveBeenCalled()
    const done = within(dialog).getByRole('button', { name: 'Done' })
    expect(done).toHaveFocus()

    fireEvent.click(done)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('reopens on a blank form, never on the last "Report sent"', async () => {
    vi.mocked(createReport).mockResolvedValue(true)
    const props = {
      onOpenChange: vi.fn(),
      targetActorId,
      statusId
    }
    const { rerender } = render(<ReportDialog open {...props} />)
    await submit()
    expect(screen.getByRole('heading', { name: 'Report sent' })).toBeVisible()

    rerender(<ReportDialog open={false} {...props} />)
    rerender(<ReportDialog open {...props} />)
    // Reset while rendering the opening: the form is there at once.
    expect(screen.getByRole('heading', { name: 'Report post' })).toBeVisible()
    expect(
      await screen.findByRole('heading', { name: 'Report post' })
    ).toBeVisible()
    expect(screen.queryByText('Report sent')).not.toBeInTheDocument()
  })

  it('closes and hands over to onReported when the caller confirms it', async () => {
    vi.mocked(createReport).mockResolvedValue(true)
    const onReported = vi.fn()
    const { onOpenChange } = renderDialog({ onReported })

    await submit()

    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onReported).toHaveBeenCalledTimes(1)
    expect(onReported).toHaveBeenCalledWith({
      forwarded: false,
      toBluesky: false
    })
    expect(screen.queryByText('Report sent')).not.toBeInTheDocument()
  })

  it.each([
    ['the server rejects the report', () => Promise.resolve(false)],
    ['the request throws', () => Promise.reject(new Error('network down'))]
  ])('shows an error and stays open when %s', async (_name, impl) => {
    vi.mocked(createReport).mockImplementation(impl)
    const { onOpenChange } = renderDialog()

    await submit()

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Failed to submit report. Please try again.'
    )
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.queryByText('Report sent')).not.toBeInTheDocument()
  })

  it('closes without reporting when cancelled', () => {
    const { onOpenChange } = renderDialog()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(createReport).not.toHaveBeenCalled()
  })

  it('ignores Escape while the report is being sent', () => {
    vi.mocked(createReport).mockReturnValue(new Promise(() => {}))
    const { onOpenChange } = renderDialog()

    fireEvent.click(screen.getByRole('button', { name: 'Submit report' }))
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })

    expect(onOpenChange).not.toHaveBeenCalled()
  })

  describe('citing server rules', () => {
    it('lists the rules and sends the picked ones', async () => {
      vi.mocked(createReport).mockResolvedValue(true)
      renderDialog()

      await pickViolation()

      const group = screen.getByRole('group', { name: 'Which rules?' })
      const kind = within(group).getByRole('checkbox', { name: 'Be kind' })
      expect(kind).toHaveAccessibleDescription('No harassment or hate.')
      fireEvent.click(kind)
      await submit()

      expect(createReport).toHaveBeenCalledWith(
        expect.objectContaining({ category: 'violation', ruleIds: ['1'] })
      )
    })

    it('asks for a rule before sending', async () => {
      renderDialog()

      await pickViolation()
      // What the checkbox says at the moment focus lands on it.
      let focusedWith: { invalid: string | null; description: string } | null =
        null
      const onFocusIn = (event: FocusEvent) => {
        const target = event.target as HTMLElement
        if (target.getAttribute('type') !== 'checkbox') return
        focusedWith = {
          invalid: target.getAttribute('aria-invalid'),
          description: (target.getAttribute('aria-describedby') ?? '')
            .split(' ')
            .map((id) => document.getElementById(id)?.textContent ?? '')
            .join(' ')
        }
      }
      document.addEventListener('focusin', onFocusIn)
      await submit()
      document.removeEventListener('focusin', onFocusIn)

      const message = screen.getByRole('alert')
      expect(message).toHaveTextContent('Pick the rules this post breaks.')
      expect(createReport).not.toHaveBeenCalled()
      const group = screen.getByRole('group', { name: 'Which rules?' })
      expect(group).toContainElement(message)
      const first = within(group).getAllByRole('checkbox')[0]
      expect(first).toHaveFocus()
      expect(focusedWith).toEqual({
        invalid: 'true',
        description: expect.stringContaining('Pick the rules this post breaks.')
      })

      fireEvent.click(first)
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('shows that the rules are loading', async () => {
      const deferred = createDeferred<Rule[]>()
      vi.mocked(getInstanceRules).mockReturnValue(deferred.promise)
      renderDialog()

      await pickViolation()
      expect(screen.getByRole('status')).toHaveTextContent(
        'Loading the server’s rules…'
      )

      await act(async () => deferred.resolve(rules))
      expect(
        screen.getByRole('checkbox', { name: 'No spam' })
      ).toBeInTheDocument()
    })

    it('lets the report go without a rule when the rules fail to load, and retries', async () => {
      vi.mocked(createReport).mockResolvedValue(true)
      vi.mocked(getInstanceRules).mockRejectedValueOnce(new Error('down'))
      renderDialog()

      await pickViolation()
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Couldn’t load the server’s rules'
      )

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
      })
      expect(screen.getByRole('checkbox', { name: 'Be kind' })).toBeVisible()
      expect(getInstanceRules).toHaveBeenCalledTimes(2)
    })

    it('sends a violation without rules when the server lists none', async () => {
      vi.mocked(createReport).mockResolvedValue(true)
      vi.mocked(getInstanceRules).mockResolvedValue([])
      renderDialog()

      await pickViolation()
      expect(
        screen.getByText('This server hasn’t listed any rules.')
      ).toBeInTheDocument()
      await submit()

      expect(createReport).toHaveBeenCalledWith(
        expect.not.objectContaining({ ruleIds: expect.anything() })
      )
      expect(createReport).toHaveBeenCalledWith(
        expect.objectContaining({ category: 'violation' })
      )
    })

    it('drops the rules when another reason is picked', async () => {
      vi.mocked(createReport).mockResolvedValue(true)
      renderDialog()

      await pickViolation()
      fireEvent.click(screen.getByRole('checkbox', { name: 'Be kind' }))
      fireEvent.click(screen.getByRole('radio', { name: "It's spam" }))
      await submit()

      expect(createReport).toHaveBeenCalledWith(
        expect.not.objectContaining({ ruleIds: expect.anything() })
      )
    })
  })

  describe('forwarding to the account’s server', () => {
    it('offers no copy for an account on this server', () => {
      renderDialog()

      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    })

    it('sends a copy only when asked', async () => {
      vi.mocked(createReport).mockResolvedValue(true)
      renderDialog({ forwardDomain: 'remote.example' })

      const forward = screen.getByRole('checkbox', {
        name: 'Also send a copy to remote.example'
      })
      expect(forward).not.toBeChecked()
      fireEvent.click(forward)
      await submit()

      expect(createReport).toHaveBeenCalledWith(
        expect.objectContaining({ forward: true })
      )
      expect(screen.getByRole('status')).toHaveTextContent(
        'An anonymous copy is on its way to remote.example.'
      )
    })

    it('keeps the report on this server by default', async () => {
      vi.mocked(createReport).mockResolvedValue(true)
      renderDialog({ forwardDomain: 'remote.example' })

      await submit()

      expect(createReport).toHaveBeenCalledWith(
        expect.not.objectContaining({ forward: expect.anything() })
      )
      expect(screen.getByRole('status')).not.toHaveTextContent('copy')
    })
  })

  describe('a Bluesky account', () => {
    const viewer = 'https://local.test/users/me'
    const blueskyTarget =
      'https://bsky.app/profile/did:plc:abcdefghijklmnopqrstuvwx'
    const link = (moderationAllowed: boolean) =>
      setLinkedBlueskyAccount(viewer, {
        did: 'did:plc:me1234567890abcdefghijkl',
        handle: 'me.bsky.social',
        pdsUrl: 'https://bsky.social',
        authType: 'oauth',
        domainHandle: false,
        sessionActive: true,
        fullAccess: false,
        missingModeration: !moderationAllowed,
        moderationAllowed,
        lastSyncedAt: null,
        homePaused: false,
        syncError: null,
        crosspostByDefault: false
      })
    const renderBluesky = () =>
      renderDialog({
        targetActorId: blueskyTarget,
        statusId: undefined,
        viewerActorId: viewer
      })

    afterEach(() => {
      resetBlueskyAccountStore()
    })

    it('sends it to Bluesky moderation too by default', async () => {
      link(true)
      vi.mocked(createReport).mockResolvedValue(true)
      renderBluesky()

      expect(
        screen.getByRole('checkbox', {
          name: 'Also send to Bluesky moderation'
        })
      ).toBeChecked()
      expect(
        screen.getByText(
          'Bluesky’s moderators see the account, your reason and your Bluesky handle.'
        )
      ).toBeInTheDocument()
      await submit()

      expect(createReport).toHaveBeenCalledWith(
        expect.objectContaining({
          targetActorId: blueskyTarget,
          forwardToBluesky: true
        })
      )
      expect(createReport).toHaveBeenCalledWith(
        expect.not.objectContaining({ forward: expect.anything() })
      )
      expect(screen.getByRole('status')).toHaveTextContent(
        'A copy is on its way to Bluesky’s moderators.'
      )
    })

    it('keeps it here when the box is unticked', async () => {
      link(true)
      vi.mocked(createReport).mockResolvedValue(true)
      renderBluesky()

      fireEvent.click(
        screen.getByRole('checkbox', {
          name: 'Also send to Bluesky moderation'
        })
      )
      await submit()

      expect(createReport).toHaveBeenCalledWith(
        expect.not.objectContaining({
          forwardToBluesky: expect.anything()
        })
      )
      expect(screen.getByRole('status')).not.toHaveTextContent('copy')
    })

    it('asks a link without the report permission to sign in again', async () => {
      link(false)
      vi.mocked(createReport).mockResolvedValue(true)
      renderBluesky()

      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
      expect(
        screen.getByRole('link', { name: 'Sign in to Bluesky again' })
      ).toHaveAttribute('href', '/settings/networks')
      await submit()

      expect(createReport).toHaveBeenCalledWith(
        expect.not.objectContaining({
          forwardToBluesky: expect.anything()
        })
      )
    })
  })
})
