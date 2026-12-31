/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import { getDatabase } from '@/lib/database'
import { Database } from '@/lib/database/types'
import { signConfirmationCode } from '@/lib/services/auth/confirmationCode'
import { getServerAuthSession } from '@/lib/services/auth/getSession'

import { confirmAccount } from './actions'
import Page from './page'

vi.mock('@/app/(nosidebar)/getAuthLogoSrc', () => ({
  getAuthLogoSrc: async () => '/logo-nav.png'
}))

vi.mock('@/lib/database', () => ({
  getDatabase: vi.fn()
}))

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi.fn()
}))

const redirectMock = vi.fn((path: string) => path)
vi.mock('next/navigation', () => ({
  redirect: (path: string) => redirectMock(path)
}))

// The link carries the stored code signed.
const VALID_CODE = signConfirmationCode('valid-code')
const USED_CODE = signConfirmationCode('used-code')

const aSession = { user: { email: 'rider@example.com' } } as Awaited<
  ReturnType<typeof getServerAuthSession>
>

const confirmButton = () =>
  screen.getByRole('button', { name: 'Confirm account' })

describe('/auth/confirmation page', () => {
  const verifyAccountMock = vi.fn()
  const mockDatabase = {
    verifyAccount: verifyAccountMock
  } as unknown as Database

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getDatabase).mockReturnValue(mockDatabase)
  })

  it('opening the link only shows the button: the code is not used', async () => {
    vi.mocked(getServerAuthSession).mockResolvedValue(null)

    render(
      await Page({
        searchParams: Promise.resolve({ verificationCode: VALID_CODE })
      })
    )

    expect(verifyAccountMock).not.toHaveBeenCalled()
    expect(
      screen.getByRole('heading', { level: 1, name: 'Confirm your account' })
    ).toBeInTheDocument()
    expect(confirmButton()).toHaveAttribute('type', 'submit')
    expect(
      document.querySelector('input[type="hidden"][name="verificationCode"]')
    ).toHaveValue(VALID_CODE)
  })

  it('confirms the account when the button is pressed', async () => {
    vi.mocked(getServerAuthSession).mockResolvedValue(null)
    verifyAccountMock.mockResolvedValue({ id: 'account-1' })
    render(
      await Page({
        searchParams: Promise.resolve({ verificationCode: VALID_CODE })
      })
    )

    fireEvent.click(confirmButton())

    expect(
      await screen.findByText('Your account is confirmed')
    ).toBeInTheDocument()
    expect(verifyAccountMock).toHaveBeenCalledWith({
      verificationCode: 'valid-code'
    })
    expect(
      screen.getByRole('link', { name: 'Continue to sign in' })
    ).toHaveAttribute('href', '/auth/signin')
    // The form that held the pressed button is gone: focus moves to the answer.
    expect(screen.getByRole('status')).toHaveTextContent(
      'Your account is confirmed'
    )
    // Focus is on the answer's wrapper itself, not left on the page body
    // (moved in an effect after the answer renders).
    await waitFor(() => expect(document.activeElement).not.toBe(document.body))
    expect(document.activeElement).toHaveAttribute('tabindex', '-1')
    expect(document.activeElement).toContainElement(screen.getByRole('status'))
  })

  it('goes on to the shared post the account was made from', async () => {
    vi.mocked(getServerAuthSession).mockResolvedValue(null)
    verifyAccountMock.mockResolvedValue({ id: 'account-1' })
    render(
      await Page({
        searchParams: Promise.resolve({
          verificationCode: VALID_CODE,
          redirectBack: '/@ada@example.com/0198c1f2-7a3b-7c4d-8e5f-0123456789ab'
        })
      })
    )
    fireEvent.click(confirmButton())

    expect(
      await screen.findByRole('link', { name: 'Continue to sign in' })
    ).toHaveAttribute(
      'href',
      '/auth/signin?redirectBack=%2F%40ada%40example.com%2F0198c1f2-7a3b-7c4d-8e5f-0123456789ab'
    )
  })

  it('keeps the shared post for a refused code on the way to sign in, not in a new email', async () => {
    vi.mocked(getServerAuthSession).mockResolvedValue(null)
    verifyAccountMock.mockResolvedValue(null)
    render(
      await Page({
        searchParams: Promise.resolve({
          verificationCode: USED_CODE,
          redirectBack: '/@ada@example.com/0198c1f2-7a3b-7c4d-8e5f-0123456789ab'
        })
      })
    )
    fireEvent.click(confirmButton())

    expect(
      await screen.findByRole('link', { name: 'Send it again' })
    ).toHaveAttribute('href', '/auth/confirmation/new')
    expect(
      screen.getByRole('link', { name: 'Back to sign in' })
    ).toHaveAttribute(
      'href',
      '/auth/signin?redirectBack=%2F%40ada%40example.com%2F0198c1f2-7a3b-7c4d-8e5f-0123456789ab'
    )
  })

  it.each(['//evil.example', '/\\evil.example', '/api/x', '/auth/signin'])(
    'ignores %j in the link',
    async (redirectBack) => {
      vi.mocked(getServerAuthSession).mockResolvedValue(null)
      verifyAccountMock.mockResolvedValue({ id: 'account-1' })
      render(
        await Page({
          searchParams: Promise.resolve({
            verificationCode: VALID_CODE,
            redirectBack
          })
        })
      )
      fireEvent.click(confirmButton())

      expect(
        await screen.findByRole('link', { name: 'Continue to sign in' })
      ).toHaveAttribute('href', '/auth/signin')
    }
  )

  it('offers a new link when the pressed code is not valid', async () => {
    vi.mocked(getServerAuthSession).mockResolvedValue(null)
    verifyAccountMock.mockResolvedValue(null)
    render(
      await Page({
        searchParams: Promise.resolve({ verificationCode: USED_CODE })
      })
    )

    fireEvent.click(confirmButton())

    expect(
      await screen.findByText("This link doesn't work")
    ).toBeInTheDocument()
    // The answer to a press speaks, and focus moves to it.
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent("This link doesn't work")
    await waitFor(() => expect(document.activeElement).not.toBe(document.body))
    expect(document.activeElement).toHaveAttribute('tabindex', '-1')
    expect(document.activeElement).toContainElement(alert)
    expect(screen.getByRole('link', { name: 'Send it again' })).toHaveAttribute(
      'href',
      '/auth/confirmation/new'
    )
    expect(
      screen.getByRole('link', { name: 'Back to sign in' })
    ).toHaveAttribute('href', '/auth/signin')
  })

  it('still shows the button to a signed-in visitor with a code', async () => {
    vi.mocked(getServerAuthSession).mockResolvedValue(aSession)

    render(
      await Page({
        searchParams: Promise.resolve({ verificationCode: VALID_CODE })
      })
    )

    expect(redirectMock).not.toHaveBeenCalled()
    expect(confirmButton()).toBeInTheDocument()
  })

  it('uses the first code when verificationCode is repeated', async () => {
    vi.mocked(getServerAuthSession).mockResolvedValue(null)

    render(
      await Page({
        searchParams: Promise.resolve({
          verificationCode: ['first-code', 'second-code']
        })
      })
    )

    expect(
      document.querySelector('input[type="hidden"][name="verificationCode"]')
    ).toHaveValue('first-code')
  })

  it.each([[{}], [{ verificationCode: '' }]])(
    'sends a signed-in visitor with no code (%j) home',
    async (searchParams) => {
      vi.mocked(getServerAuthSession).mockResolvedValue(aSession)

      await Page({ searchParams: Promise.resolve(searchParams) })

      expect(redirectMock).toHaveBeenCalledWith('/')
      expect(verifyAccountMock).not.toHaveBeenCalled()
    }
  )

  it('tells a signed-out visitor with no code the link does not work', async () => {
    vi.mocked(getServerAuthSession).mockResolvedValue(null)

    render(await Page({ searchParams: Promise.resolve({}) }))

    expect(redirectMock).not.toHaveBeenCalled()
    expect(screen.getByText("This link doesn't work")).toBeInTheDocument()
    // At load it is page content, not news: no alert role.
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('confirmAccount', () => {
  const verifyAccountMock = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getDatabase).mockReturnValue({
      verifyAccount: verifyAccountMock
    } as unknown as Database)
  })

  const form = (code?: string) => {
    const data = new FormData()
    if (code !== undefined) data.set('verificationCode', code)
    return data
  }

  it('reports whether the code confirmed an account', async () => {
    verifyAccountMock.mockResolvedValueOnce({ id: 'account-1' })
    await expect(
      confirmAccount({ status: 'idle' }, form(VALID_CODE))
    ).resolves.toEqual({ status: 'verified' })
    expect(verifyAccountMock).toHaveBeenLastCalledWith({
      verificationCode: 'valid-code'
    })

    verifyAccountMock.mockResolvedValueOnce(null)
    await expect(
      confirmAccount({ status: 'idle' }, form(USED_CODE))
    ).resolves.toEqual({ status: 'invalid' })
  })

  it('never looks up an empty or missing code', async () => {
    await expect(confirmAccount({ status: 'idle' }, form(''))).resolves.toEqual(
      { status: 'invalid' }
    )
    await expect(confirmAccount({ status: 'idle' }, form())).resolves.toEqual({
      status: 'invalid'
    })
    expect(verifyAccountMock).not.toHaveBeenCalled()
  })

  it('never looks up a code this server did not sign, the stored one included', async () => {
    for (const code of ['valid-code', 'valid-code.not-its-signature']) {
      await expect(
        confirmAccount({ status: 'idle' }, form(code))
      ).resolves.toEqual({ status: 'invalid' })
    }
    expect(verifyAccountMock).not.toHaveBeenCalled()
  })

  it('throws when the database is not available', async () => {
    vi.mocked(getDatabase).mockReturnValue(null)
    await expect(
      confirmAccount({ status: 'idle' }, form(VALID_CODE))
    ).rejects.toThrow('Database is not available')
  })
})
