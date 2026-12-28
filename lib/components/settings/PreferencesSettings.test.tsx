/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import type { PreferencesInput } from '@/lib/client'
import {
  PlaybackPreferencesProvider,
  usePlaybackPreferences
} from '@/lib/components/preferences/PlaybackPreferencesContext'
import {
  PostModerationProvider,
  usePostModerationContext
} from '@/lib/components/preferences/PostModerationContext'
import { getLanguageOptions } from '@/lib/utils/language/languageOptions'
import { VISIBILITY_HINTS } from '@/lib/utils/visibilityText'

import { PreferencesSettings } from './PreferencesSettings'

const mockUpdatePreferences = vi.fn()

vi.mock('@/lib/client', () => ({
  updatePreferences: (preferences: unknown) =>
    mockUpdatePreferences(preferences)
}))

const initialPreferences: PreferencesInput = {
  visibility: 'public',
  quotePolicy: 'public',
  sensitive: false,
  language: 'en',
  expandMedia: 'default',
  expandSpoilers: false,
  autoplayGifs: false,
  showOwnPosts: true,
  showOwnBoosts: false,
  showCounts: true
}

const props = {
  initialPreferences,
  languageOptions: getLanguageOptions(initialPreferences.language)
}

describe('PreferencesSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUpdatePreferences.mockResolvedValue(true)
  })

  it('renders posting defaults and reading sections', () => {
    render(<PreferencesSettings {...props} />)

    expect(screen.getByText('Posting defaults')).toBeInTheDocument()
    expect(screen.getByText('Reading')).toBeInTheDocument()
    expect(screen.getByLabelText('Posting privacy')).toBeInTheDocument()
    expect(screen.getByLabelText('Who can quote')).toBeInTheDocument()
    expect(screen.getByLabelText('Posting language')).toBeInTheDocument()
  })

  it('saves the changed quote policy', async () => {
    render(<PreferencesSettings {...props} />)

    fireEvent.change(screen.getByLabelText('Who can quote'), {
      target: { value: 'followers' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(mockUpdatePreferences).toHaveBeenCalledWith(
        expect.objectContaining({ quotePolicy: 'followers' })
      )
    )
  })

  it('reflects the initial quote policy in the select', () => {
    render(
      <PreferencesSettings
        {...props}
        initialPreferences={{ ...initialPreferences, quotePolicy: 'nobody' }}
      />
    )

    expect(
      (screen.getByLabelText('Who can quote') as HTMLSelectElement).value
    ).toBe('nobody')
  })

  it('disables Save until a preference changes', () => {
    render(<PreferencesSettings {...props} />)

    const save = screen.getByRole('button', { name: 'Save' })
    expect(save).toBeDisabled()

    fireEvent.change(screen.getByLabelText('Posting privacy'), {
      target: { value: 'unlisted' }
    })
    expect(save).toBeEnabled()
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()
  })

  it('saves changed preferences and shows the saved badge', async () => {
    render(<PreferencesSettings {...props} />)

    fireEvent.change(screen.getByLabelText('Posting language'), {
      target: { value: 'de' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(mockUpdatePreferences).toHaveBeenCalledWith(
        expect.objectContaining({ language: 'de' })
      )
    )
    expect(await screen.findByText('Saved')).toBeInTheDocument()
    // After a successful save the form is no longer dirty, so Save disables
    // again until the next change.
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  it('shows an error message when saving fails', async () => {
    mockUpdatePreferences.mockResolvedValue(false)
    render(<PreferencesSettings {...props} />)

    fireEvent.change(screen.getByLabelText('Posting privacy'), {
      target: { value: 'private' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(
      await screen.findByText(/Failed to save preferences/i)
    ).toBeInTheDocument()
  })

  it('updates PlaybackPreferencesContext when autoplayGifs is saved', async () => {
    const Consumer = () => {
      const { autoplayGifs } = usePlaybackPreferences()
      return <div data-testid="context-val">{String(autoplayGifs)}</div>
    }

    render(
      <PlaybackPreferencesProvider actorId="act-1" initialAutoplayGifs={false}>
        <Consumer />
        <PreferencesSettings {...props} />
      </PlaybackPreferencesProvider>
    )

    expect(screen.getByTestId('context-val').textContent).toBe('false')

    fireEvent.click(screen.getByLabelText('Autoplay animated GIFs'))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(mockUpdatePreferences).toHaveBeenCalledWith(
        expect.objectContaining({ autoplayGifs: true })
      )
    )

    expect(await screen.findByText('Saved')).toBeInTheDocument()
    expect(screen.getByTestId('context-val').textContent).toBe('true')
  })

  it('shows the Timeline and count switches with Mastodon’s defaults and saves them', async () => {
    const Consumer = () => {
      const { showCounts } = usePlaybackPreferences()
      return <div data-testid="counts-val">{String(showCounts)}</div>
    }
    render(
      <PlaybackPreferencesProvider actorId="act-1">
        <Consumer />
        <PreferencesSettings {...props} />
      </PlaybackPreferencesProvider>
    )

    expect(screen.getByLabelText('Show my own posts in Timeline')).toBeChecked()
    expect(
      screen.getByLabelText('Show my own reposts in Timeline')
    ).not.toBeChecked()
    expect(
      screen.getByLabelText('Show interaction counts in feeds')
    ).toBeChecked()

    fireEvent.click(screen.getByLabelText('Show my own reposts in Timeline'))
    fireEvent.click(screen.getByLabelText('Show interaction counts in feeds'))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(mockUpdatePreferences).toHaveBeenCalledWith(
        expect.objectContaining({
          showOwnPosts: true,
          showOwnBoosts: true,
          showCounts: false
        })
      )
    )
    expect(await screen.findByText('Saved')).toBeInTheDocument()
    expect(screen.getByTestId('counts-val').textContent).toBe('false')
  })

  it('updates the post covers’ media display when it is saved', async () => {
    const Consumer = () => {
      const { mediaDisplay } = usePostModerationContext()
      return <div data-testid="media-display">{mediaDisplay}</div>
    }

    render(
      <PostModerationProvider actorId="act-1" initialMediaDisplay="default">
        <Consumer />
        <PreferencesSettings {...props} />
      </PostModerationProvider>
    )

    fireEvent.click(screen.getByText('Hide all media'))
    expect(screen.getByTestId('media-display').textContent).toBe('default')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('Saved')).toBeInTheDocument()
    expect(screen.getByTestId('media-display').textContent).toBe('hide_all')
  })

  describe('media display rows', () => {
    it('selects an option from its label', () => {
      render(<PreferencesSettings {...props} />)

      fireEvent.click(screen.getByText('Hide all media'))
      expect(
        screen.getByRole('radio', { name: /Hide all media/ })
      ).toBeChecked()
    })
  })

  it('names each posting privacy with the shared visibility hint', () => {
    render(<PreferencesSettings {...props} />)

    const select = screen.getByLabelText('Posting privacy') as HTMLSelectElement
    expect(
      Array.from(select.options).map((option) => option.textContent)
    ).toEqual([
      `Public — ${VISIBILITY_HINTS.public}`,
      `Unlisted — ${VISIBILITY_HINTS.unlisted}`,
      `Followers — ${VISIBILITY_HINTS.private}`,
      `Direct — ${VISIBILITY_HINTS.direct}`
    ])
  })

  it('offers every ISO 639-1 language, named in English and in its own', () => {
    render(<PreferencesSettings {...props} />)

    const select = screen.getByLabelText(
      'Posting language'
    ) as HTMLSelectElement
    expect(select.options).toHaveLength(183)
    expect(select.value).toBe('en')
    expect(
      Array.from(select.options).find((option) => option.value === 'de')
        ?.textContent
    ).toBe('German — Deutsch')
  })

  it('keeps a stored language outside the list selectable', () => {
    render(
      <PreferencesSettings
        initialPreferences={{ ...initialPreferences, language: 'zh-TW' }}
        languageOptions={getLanguageOptions('zh-TW')}
      />
    )

    const select = screen.getByLabelText(
      'Posting language'
    ) as HTMLSelectElement
    expect(select.value).toBe('zh-TW')
    expect(select.options).toHaveLength(184)
  })
})
