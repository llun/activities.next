/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor
} from '@testing-library/react'

import { updateEmailNotifications } from '@/lib/client'

import { NotificationSettings } from './NotificationSettings'

const mockGetVapidKey = vi.fn()

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => '/settings/notifications',
  useSearchParams: () => new URLSearchParams()
}))

vi.mock('@/lib/client', () => ({
  getVapidKey: () => mockGetVapidKey(),
  subscribePushNotifications: vi.fn(),
  unsubscribePushNotifications: vi.fn(),
  updateEmailNotifications: vi.fn(),
  updatePushNotifications: vi.fn()
}))

describe('Notification settings', () => {
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  const notificationTypes = [
    {
      key: 'mention',
      label: 'Mentions',
      description: 'Someone mentions you'
    }
  ]
  const actors = [
    {
      id: 'actor-1',
      username: 'alice',
      domain: 'llun.test',
      name: 'Alice'
    }
  ]

  beforeEach(() => {
    mockGetVapidKey.mockResolvedValue(null)
    Object.defineProperty(window, 'PushManager', {
      configurable: true,
      value: function PushManager() {}
    })
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn()
      }
    })
  })

  it('leaves out the Push column when push is not configured, naming no environment variable', async () => {
    render(
      <NotificationSettings
        actorId="actor-1"
        accountEmail="alice@llun.test"
        actors={actors}
        notificationTypes={notificationTypes}
      />
    )

    await waitFor(() => expect(mockGetVapidKey).toHaveBeenCalled())
    expect(
      screen.getByRole('columnheader', { name: 'Email' })
    ).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'Push' })).toBeNull()
    expect(
      screen.queryByRole('switch', { name: 'Mentions push notifications' })
    ).toBeNull()
    expect(screen.queryByText(/ACTIVITIES_/)).not.toBeInTheDocument()
  })

  it('shows the Push column when the server sends push', async () => {
    mockGetVapidKey.mockResolvedValue('vapid-key')
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: { permission: 'default' }
    })
    vi.mocked(navigator.serviceWorker.getRegistration).mockResolvedValue(
      undefined
    )

    render(
      <NotificationSettings
        actorId="actor-1"
        accountEmail="alice@llun.test"
        actors={actors}
        notificationTypes={notificationTypes}
      />
    )

    expect(
      await screen.findByRole('columnheader', { name: 'Push' })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('switch', { name: 'Mentions push notifications' })
    ).toBeDisabled()
  })

  it('shows Saved on Channels when the Email switch saves', async () => {
    vi.mocked(updateEmailNotifications).mockResolvedValue(true)
    render(
      <NotificationSettings
        actorId="actor-1"
        accountEmail="alice@llun.test"
        actors={actors}
        notificationTypes={notificationTypes}
      />
    )

    expect(screen.getByText('Sent to alice@llun.test.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('switch', { name: 'Email' }))

    const channels = screen
      .getByRole('heading', { name: 'Channels' })
      .closest('section') as HTMLElement
    await waitFor(() => expect(channels).toHaveTextContent('Saved'))
  })

  it('leaves the frequent kinds off email by default, keeps a stored choice, New reports on', () => {
    render(
      <NotificationSettings
        actorId="actor-1"
        accountEmail="alice@llun.test"
        actors={actors}
        emailNotifications={{ update: true, reblog: true }}
        notificationTypes={[
          { key: 'like', label: 'Likes', description: '' },
          { key: 'reblog', label: 'Reposts', description: '' },
          { key: 'emoji_reaction', label: 'Reactions', description: '' },
          { key: 'status', label: 'New posts', description: '' },
          { key: 'poll', label: 'Polls ended', description: '' },
          { key: 'update', label: 'Edits', description: '' },
          { key: 'admin_report', label: 'New reports', description: '' }
        ]}
      />
    )
    const state = (label: string) =>
      screen
        .getByRole('switch', { name: `${label} email notifications` })
        .getAttribute('aria-checked')
    expect(state('Likes')).toBe('false')
    expect(state('Reposts')).toBe('true')
    expect(state('Reactions')).toBe('false')
    expect(state('New posts')).toBe('false')
    expect(state('Polls ended')).toBe('false')
    expect(state('Edits')).toBe('true')
    expect(state('New reports')).toBe('true')
  })

  it('shows the Email channel off when only off-by-default kinds are listed and unset', () => {
    render(
      <NotificationSettings
        actorId="actor-1"
        accountEmail="alice@llun.test"
        actors={actors}
        notificationTypes={[
          { key: 'status', label: 'New posts', description: '' }
        ]}
      />
    )
    expect(screen.getByRole('switch', { name: 'Email' })).toHaveAttribute(
      'aria-checked',
      'false'
    )
  })

  it('renders a link to change email address pointing to /account', async () => {
    render(
      <NotificationSettings
        actorId="actor-1"
        accountEmail="alice@llun.test"
        actors={actors}
        notificationTypes={notificationTypes}
      />
    )

    const link = await screen.findByRole('link', {
      name: 'Change email address'
    })
    expect(link).toHaveAttribute('href', '/account/email')
  })
})
