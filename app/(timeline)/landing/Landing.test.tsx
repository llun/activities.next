/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen, within } from '@testing-library/react'
import type { ComponentProps } from 'react'

import { Status } from '@/lib/types/domain/status'

import { Landing } from './Landing'

// The public feed reuses the timeline `Posts` client component; stub it so the
// test focuses on the landing's variant selection and prop forwarding.
vi.mock('@/lib/components/posts/posts', () => ({
  Posts: ({
    currentTime,
    statuses,
    prioritizeFirstMedia
  }: {
    currentTime: number
    statuses: Status[]
    prioritizeFirstMedia?: boolean
  }) => (
    <div
      data-testid="posts"
      data-current-time={currentTime}
      data-current-time-type={typeof currentTime}
      data-count={statuses.length}
      data-prioritize-first-media={String(prioritizeFirstMedia)}
    />
  )
}))

const renderLanding = (statuses: Status[], signupOpen?: boolean) =>
  render(
    <Landing
      host="llun.social"
      heroLogoSrc="/logo.png"
      feedLogoSrc="/logo-nav.png"
      currentTime={1_700_000_000_000}
      statuses={statuses}
      serviceName="Activities"
      signupOpen={signupOpen}
      hasFitness
    />
  )

describe('Landing', () => {
  it('shows the brand hero when there are no public posts', () => {
    renderLanding([])

    expect(
      screen.getByText('Posts and fitness activity, on a server you own.')
    ).toBeInTheDocument()
    expect(screen.queryByTestId('posts')).not.toBeInTheDocument()
    // Auth card is always present.
    expect(screen.getByText('Join Activities')).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Create account' })
    ).toHaveAttribute('href', '/auth/signup')
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/auth/signin'
    )
  })

  it('previews the public feed when the server has public posts', () => {
    renderLanding([{ id: 'p1' }, { id: 'p2' }] as unknown as Status[])

    const posts = screen.getByTestId('posts')
    expect(posts).toBeInTheDocument()
    expect(posts).toHaveAttribute('data-count', '2')
    expect(posts).toHaveAttribute('data-prioritize-first-media', 'true')
    expect(screen.getByText('llun.social')).toBeInTheDocument()
    expect(screen.queryByText('happening next.')).not.toBeInTheDocument()
  })

  it('lets the feed wrapper grow with the feed so the bar sticks the whole scroll', () => {
    renderLanding([{ id: 'p1' }] as unknown as Status[])

    // The bar is `sticky` inside this wrapper, so any height that tracks the
    // scrolling column (`h-full`, `min-h-full`, `h-dvh`, `min-h-0`,
    // `max-h-full`, their `md:` forms) shrinks it back to the viewport and the
    // bar stops sticking after the first screen at md+. `overflow-*` can too:
    // `-hidden` clips the feed at md+; unprefixed `-hidden`/`-auto`/`-scroll`
    // let the bar scroll away below md. `-clip` is harmless, banned anyway.
    // jsdom has no layout, so the contract is "no height, size or overflow
    // utility at all"; nothing here needs even `h-auto`.
    const wrapper = screen
      .getByText('llun.social')
      .closest('.sticky')?.parentElement
    // The bar's parent is the element that holds the feed (not a bar-sized box).
    expect(wrapper).toContainElement(screen.getByTestId('posts'))
    const sizing = Array.from(wrapper?.classList ?? []).filter((name) =>
      /(?:^|:)!?(?:(?:(?:min-|max-)?h|size)-|overflow-)/.test(name)
    )
    expect(sizing).toEqual([])
  })

  describe("the feed bar's links for phones", () => {
    const feedBar = () => {
      const bar = screen.getByText('llun.social').closest('.sticky')
      return within(bar as HTMLElement)
    }

    it('offers Sign in and Create account, below md only', () => {
      renderLanding([{ id: 'p1' }] as unknown as Status[])

      const signIn = feedBar().getByRole('link', { name: 'Sign in' })
      expect(signIn).toHaveAttribute('href', '/auth/signin')
      expect(
        feedBar().getByRole('link', { name: 'Create account' })
      ).toHaveAttribute('href', '/auth/signup')
      // From md up the auth panel beside the feed has them.
      expect(signIn.parentElement).toHaveClass('md:hidden')
    })

    it('cuts a long server name short instead of pushing the links out', () => {
      renderLanding([{ id: 'p1' }] as unknown as Status[])

      // jsdom has no layout, so the classes are the contract: the name's box
      // may shrink and truncates, the links never shrink.
      const host = screen.getByText('llun.social')
      expect(host).toHaveClass('truncate')
      expect(host.parentElement).toHaveClass('min-w-0')
      expect(
        feedBar().getByRole('link', { name: 'Sign in' }).parentElement
      ).toHaveClass('shrink-0')
      expect(screen.getByText('on this server')).toHaveClass('max-md:hidden')
    })

    it('offers only Sign in while sign-ups are closed', () => {
      renderLanding([{ id: 'p1' }] as unknown as Status[], false)

      expect(
        feedBar().getByRole('link', { name: 'Sign in' })
      ).toBeInTheDocument()
      expect(
        feedBar().queryByRole('link', { name: 'Create account' })
      ).not.toBeInTheDocument()
    })
  })

  it('forwards currentTime to the feed as a number (no in-render Date.now)', () => {
    renderLanding([{ id: 'p1' }] as unknown as Status[])

    const posts = screen.getByTestId('posts')
    expect(posts).toHaveAttribute('data-current-time-type', 'number')
    expect(posts).toHaveAttribute('data-current-time', '1700000000000')
  })

  it('shows the registration-closed auth card when sign-up is closed', () => {
    renderLanding([], false)

    expect(screen.getByText('Welcome back')).toBeInTheDocument()
    expect(
      screen.getByText('Sign-ups on Activities are closed')
    ).toBeInTheDocument()
    // Sign-in only — no "Create account" path.
    expect(
      screen.queryByRole('link', { name: 'Create account' })
    ).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/auth/signin'
    )
  })

  it('still previews the public feed when sign-up is closed', () => {
    renderLanding([{ id: 'p1' }] as unknown as Status[], false)

    // The left column (feed vs hero) is independent of the auth card variant.
    expect(screen.getByTestId('posts')).toBeInTheDocument()
    expect(
      screen.getByText('Sign-ups on Activities are closed')
    ).toBeInTheDocument()
  })

  it('names the visited domain when its sign-ups are closed', () => {
    render(
      <Landing
        host="birds.example"
        heroLogoSrc="/logo.png"
        feedLogoSrc="/logo-nav.png"
        currentTime={1_700_000_000_000}
        statuses={[]}
        serviceName="Bird Notes"
        signupOpen={false}
        hasFitness
        domain="birds.example"
      />
    )

    expect(
      screen.getByText('Sign-ups on Bird Notes are closed')
    ).toBeInTheDocument()
    expect(
      screen.getByText(/birds\.example isn.t accepting new members right now/)
    ).toBeInTheDocument()
    expect(screen.getByText(/Want to join Bird Notes\?/)).toBeInTheDocument()
  })

  it.each([true, false])(
    'signs in with a passkey on the sign-in page (sign-ups open: %s)',
    (signupOpen) => {
      renderLanding([], signupOpen)

      expect(
        screen.getByRole('link', { name: 'Sign in with a passkey' })
      ).toHaveAttribute('href', '/auth/signin')
      expect(screen.queryByText(/Continue with a passkey/)).toBeNull()
    }
  )

  describe('the agreement line', () => {
    const renderWith = (terms: boolean, privacy: boolean) =>
      render(
        <Landing
          host="run.example"
          heroLogoSrc="/logo.png"
          feedLogoSrc="/logo-nav.png"
          currentTime={1_700_000_000_000}
          statuses={[]}
          serviceName="Run Club"
          hasFitness
          agreement={{ terms, privacy }}
        />
      )

    it.each([
      [true, true, 'Terms and Privacy Policy.', ['Terms', 'Privacy Policy']],
      [true, false, 'Terms.', ['Terms']],
      [false, true, 'Privacy Policy.', ['Privacy Policy']]
    ])(
      'links what the domain has (terms: %s, privacy: %s)',
      (terms, privacy, ending, names) => {
        renderWith(terms, privacy)

        const line = screen.getByText(/^By continuing you agree to the/)
        expect(line).toHaveTextContent(
          `By continuing you agree to the ${ending}`,
          { normalizeWhitespace: true }
        )
        const hrefs: Record<string, string> = {
          Terms: '/terms-of-service',
          'Privacy Policy': '/privacy-policy'
        }
        expect(
          within(line)
            .getAllByRole('link')
            .map((link) => [link.textContent, link.getAttribute('href')])
        ).toEqual(names.map((name) => [name, hrefs[name]]))
      }
    )

    it('is not there when the domain has neither', () => {
      renderWith(false, false)
      expect(screen.queryByText(/By continuing/)).toBeNull()
    })
  })

  describe('on a domain that sells a plan', () => {
    const renderPaid = (props: Partial<ComponentProps<typeof Landing>> = {}) =>
      render(
        <Landing
          host="paid.example"
          heroLogoSrc="/logo.png"
          feedLogoSrc="/logo-nav.png"
          currentTime={1_700_000_000_000}
          statuses={[]}
          serviceName="Paid"
          prices={{
            month: { amount: 300, currency: 'USD' },
            year: { amount: 3600, currency: 'USD' }
          }}
          included={['Photos and videos up to 4 GB', 'Cancel any time']}
          paidDomain={{ description: 'A calm place for photos.' }}
          hasFitness
          {...props}
        />
      )

    it("names the price, and is nobody's own server", () => {
      renderPaid()
      expect(
        screen.getByText('$3 a month or $36 a year. No ads.')
      ).toBeInTheDocument()
      const included = screen.getByRole('list', {
        name: 'What your plan includes'
      })
      expect(
        within(included)
          .getAllByRole('listitem')
          .map((item) => item.textContent)
      ).toEqual(['Photos and videos up to 4 GB', 'Cancel any time'])
      expect(screen.getByText('A calm place for photos.')).toBeInTheDocument()
      expect(screen.queryByText('Self-hosted')).toBeNull()
      expect(screen.queryByText(/a server you own/)).toBeNull()
    })

    it('does without a description and a price', () => {
      renderPaid({ prices: null, paidDomain: { description: '' } })
      expect(
        screen.getByText('Posts and fitness activity.')
      ).toBeInTheDocument()
      expect(
        screen.getByText('Create an account or sign in to continue.')
      ).toBeInTheDocument()
      expect(screen.queryByRole('list')).toBeNull()
    })

    it('says to come back tomorrow when today is full', () => {
      renderPaid({ signupOpen: false, signupFull: true, prices: null })
      expect(
        screen.getByText('Sign-ups are full for today')
      ).toBeInTheDocument()
      expect(screen.getByText('Come back tomorrow.')).toBeInTheDocument()
      expect(screen.queryByText(/invite/)).toBeNull()
      expect(screen.queryByRole('link', { name: 'Create account' })).toBeNull()
    })
  })
})
