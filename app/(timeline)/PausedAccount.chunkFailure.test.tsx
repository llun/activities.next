/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'

import { PausedAccount } from './PausedAccount'

vi.mock('next/dynamic', async () => ({
  default: (await import('next/dist/shared/lib/app-dynamic')).default
}))

vi.mock('next/navigation', () => ({ usePathname: () => '/' }))

vi.mock('./PausedCard', () => ({
  get PausedCard(): never {
    throw new Error('Loading chunk failed')
  }
}))

describe('PausedAccount when its card cannot load', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('says so instead of throwing to the route error page', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    render(
      <PausedAccount
        {...({ children: null } as unknown as ComponentProps<
          typeof PausedAccount
        >)}
      />
    )
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load")
  })
})
