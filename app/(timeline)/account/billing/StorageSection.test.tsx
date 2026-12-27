/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'

import { changeExtraStorage, quoteExtraStorage } from '@/lib/client'

import { type ExtraStorage, StorageSection } from './StorageSection'

const refresh = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))
vi.mock('@/lib/client', () => ({
  changeExtraStorage: vi.fn(),
  quoteExtraStorage: vi.fn()
}))

const GIGABYTE = 1024 ** 3
const END = Date.UTC(2027, 0, 23, 12)

const renderSection = (
  extra: Partial<ExtraStorage> | null = {},
  { used = 2, limit = 4 } = {}
) =>
  render(
    <StorageSection
      usedBytes={used * GIGABYTE}
      limitBytes={limit * GIGABYTE}
      extra={
        extra && {
          now: 0,
          next: 0,
          stepBytes: 4 * GIGABYTE,
          interval: 'month',
          price: { amount: 300, currency: 'USD' },
          periodEnd: END,
          pending: null,
          isSold: true,
          ...extra
        }
      }
    />
  )

const choose = async (steps: number) => {
  fireEvent.change(screen.getByLabelText(/Extra storage/), {
    target: { value: String(steps) }
  })
  await act(() => vi.advanceTimersByTimeAsync(600))
}
const press = (name: string | RegExp) =>
  act(async () => {
    fireEvent.click(screen.getByRole('button', { name }))
  })

describe('StorageSection', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.mocked(changeExtraStorage).mockReset().mockResolvedValue(null)
    vi.mocked(quoteExtraStorage)
      .mockReset()
      .mockResolvedValue({
        due: { amount: 450, currency: 'USD' },
        quotedAt: 1_800_000_000
      })
    refresh.mockReset()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('says how full it is, and nothing about more where none is sold', () => {
    renderSection(null)
    expect(screen.getByText('2 GB of 4 GB')).toBeInTheDocument()
    expect(
      screen.getByRole('progressbar', { name: 'Storage used' })
    ).toHaveAttribute('aria-valuenow', '50')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.queryByText(/extra/i)).not.toBeInTheDocument()
  })

  it('names the price before it charges it', async () => {
    renderSection()
    expect(screen.getByRole('button', { name: 'Change' })).toBeDisabled()
    await choose(2)
    expect(quoteExtraStorage).toHaveBeenCalledWith(2)
    expect(
      screen.getByText(/^You pay \$4\.50 for the time until/)
    ).toHaveTextContent(
      'You pay $4.50 for the time until 23 Jan 2027, and then $6 a month for 8 GB, together with your plan.'
    )
    await press('Pay $4.50')
    expect(changeExtraStorage).toHaveBeenCalledWith({
      steps: 2,
      from: 0,
      quotedAt: 1_800_000_000
    })
    expect(
      screen.getByText('You have 8 GB of extra storage now.')
    ).toBeInTheDocument()
    expect(refresh).toHaveBeenCalled()
  })

  it('looks up only the choice the member stays at', async () => {
    renderSection()
    const select = screen.getByLabelText(/Extra storage/)
    for (const value of ['1', '2', '3']) {
      fireEvent.change(select, { target: { value } })
    }
    expect(screen.getByRole('button', { name: 'Change' })).toBeDisabled()
    await act(() => vi.advanceTimersByTimeAsync(600))
    expect(vi.mocked(quoteExtraStorage).mock.calls).toEqual([[3]])
  })

  it('takes less without a payment and says what that means', async () => {
    renderSection({ now: 2, next: 2 }, { limit: 12 })
    await choose(0)
    expect(quoteExtraStorage).not.toHaveBeenCalled()
    expect(screen.getByText(/^Nothing to pay now/)).toHaveTextContent(
      'You keep 8 GB until 23 Jan 2027, and then have no extra storage. Your files stay, but nothing new can be uploaded while they take more than 4 GB.'
    )
    await press('Change')
    expect(changeExtraStorage).toHaveBeenCalledWith({
      steps: 0,
      from: 2,
      quotedAt: undefined
    })
  })

  it('says that less was chosen before', () => {
    renderSection({ now: 3, next: 1 }, { limit: 16 })
    expect(screen.getByText(/^You have 12 GB until/)).toHaveTextContent(
      'You have 12 GB until 23 Jan 2027, and then 4 GB, $3 a month. To have more than 12 GB, first change it back to that.'
    )
    expect(screen.getAllByRole('option')).toHaveLength(4)
  })

  it('goes back to what it was when the change is refused', async () => {
    vi.mocked(changeExtraStorage).mockRejectedValue(new Error('Reload first.'))
    renderSection()
    await choose(1)
    await press('Pay $4.50')
    expect(screen.getByRole('alert')).toHaveTextContent('Reload first.')
    expect(screen.getByLabelText(/Extra storage/)).toHaveValue('0')
    expect(refresh).not.toHaveBeenCalled()
  })

  it('shows that Stripe does not say the price, and sells nothing then', async () => {
    vi.mocked(quoteExtraStorage).mockRejectedValue(new Error('No answer.'))
    renderSection()
    await choose(1)
    expect(screen.getByRole('alert')).toHaveTextContent('No answer.')
    expect(screen.getByLabelText(/Extra storage/)).toHaveValue('0')
    expect(screen.queryByText(/Looking up/)).not.toBeInTheDocument()
  })

  it('leads to a payment that waits', () => {
    renderSection({
      now: 1,
      next: 1,
      pending: { steps: 3, url: 'https://pay.example/in_1' }
    })
    expect(
      screen.getByText('8 GB more storage waits for your payment')
    ).toBeInTheDocument()
    expect(screen.getByLabelText(/Extra storage/)).toBeDisabled()
    expect(screen.getByRole('link', { name: 'Pay' })).toHaveAttribute(
      'href',
      'https://pay.example/in_1'
    )
  })

  it('says that a payment is open even without a page to pay it on', () => {
    renderSection({ now: 1, next: 1, pending: { steps: 2, url: null } })
    expect(
      screen.getByText('4 GB more storage waits for your payment')
    ).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Pay' })).not.toBeInTheDocument()
  })

  it('offers only less once it is not sold any more', () => {
    renderSection({ now: 2, next: 2, isSold: false }, { used: 20, limit: 12 })
    expect(
      screen.getAllByRole('option').map((option) => option.textContent)
    ).toEqual(['None', '4 GB, $3 a month', '8 GB, $6 a month'])
    expect(screen.getByText('Your storage is full')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Nothing new can be uploaded until you delete something.'
      )
    ).toBeInTheDocument()
  })

  it('gives back all of it while it is sold', () => {
    renderSection({ now: 2, next: 0 }, { limit: 12 })
    expect(screen.getAllByRole('option')).toHaveLength(3)
    expect(screen.getByLabelText(/Extra storage/)).toBeEnabled()
  })

  it.each([
    ['some of it is left', 1, ['None', '4 GB, $3 a month', '8 GB, $6 a month']],
    ['nothing is left, which would take a new price', 0, ['None']]
  ])(
    'gives back what is not sold any more only while %s',
    (_, next, options) => {
      renderSection({ now: 2, next, isSold: false }, { limit: 12 })
      expect(
        screen.getAllByRole('option').map((option) => option.textContent)
      ).toEqual(options)
      expect(screen.getByText(/^You have 8 GB until/)).toBeInTheDocument()
      const list = screen.getByLabelText(/Extra storage/)
      if (next === 0) expect(list).toBeDisabled()
      else expect(list).toBeEnabled()
    }
  )
})
