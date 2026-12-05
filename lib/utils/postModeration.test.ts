import {
  type BlueskyLabelPrefs,
  DEFAULT_BLUESKY_LABEL_PREFS
} from '@/lib/utils/blueskyLabels'
import {
  type PostModerationViewer,
  getPostModeration
} from '@/lib/utils/postModeration'

const viewer = (
  overrides: Partial<PostModerationViewer> = {}
): PostModerationViewer => ({
  isOwn: false,
  signedIn: true,
  labelPrefs: DEFAULT_BLUESKY_LABEL_PREFS,
  mediaDisplay: 'default',
  ...overrides
})

const nudityWarn: BlueskyLabelPrefs = {
  ...DEFAULT_BLUESKY_LABEL_PREFS,
  global: { nudity: 'warn' }
}

describe('getPostModeration', () => {
  it('hides a post Bluesky Moderation hid', () => {
    expect(
      getPostModeration(
        {
          sensitive: false,
          blueskyLabels: [{ val: '!hide', src: 'moderation' }]
        },
        viewer()
      )
    ).toEqual({ hidden: true, warning: null, mediaCover: null })
  })

  it('never covers or hides the viewer’s own post', () => {
    expect(
      getPostModeration(
        {
          sensitive: true,
          blueskyLabels: [{ val: '!hide', src: 'moderation' }]
        },
        viewer({ isOwn: true, mediaDisplay: 'hide_all' })
      )
    ).toEqual({ hidden: false, warning: null, mediaCover: null })
  })

  it('puts a warn label’s post behind the card, naming the labeler', () => {
    expect(
      getPostModeration(
        {
          sensitive: false,
          blueskyLabels: [{ val: 'misleading', src: 'moderation' }]
        },
        viewer()
      ).warning
    ).toEqual({ label: 'Misleading', labeledBy: 'Bluesky Moderation' })
  })

  it('keeps the media cover under a label warning', () => {
    expect(
      getPostModeration(
        {
          sensitive: false,
          blueskyLabels: [
            { val: 'nudity', src: 'moderation' },
            { val: '!warn', src: 'moderation' }
          ]
        },
        viewer({ labelPrefs: nudityWarn })
      )
    ).toEqual({
      hidden: false,
      warning: { label: 'Content warning', labeledBy: 'Bluesky Moderation' },
      mediaCover: { label: 'Nudity', detail: 'Labeled by Bluesky Moderation' }
    })
  })

  it('covers only the media of a media label set to warn', () => {
    expect(
      getPostModeration(
        { sensitive: false, blueskyLabels: [{ val: 'nudity', src: 'author' }] },
        viewer({ labelPrefs: nudityWarn })
      )
    ).toEqual({
      hidden: false,
      warning: null,
      mediaCover: { label: 'Nudity', detail: 'Labeled by the author' }
    })
  })

  it('lets a labeled Bluesky post’s labels decide over its sensitive flag', () => {
    expect(
      getPostModeration(
        { sensitive: true, blueskyLabels: [{ val: 'nudity', src: 'author' }] },
        viewer()
      ).mediaCover
    ).toBeNull()
  })

  it('covers a sensitive post’s media only with the default media display', () => {
    const sensitive = { sensitive: true, blueskyLabels: undefined }
    expect(getPostModeration(sensitive, viewer()).mediaCover).toEqual({
      label: 'Sensitive media',
      detail: 'Marked sensitive by the author'
    })
    expect(
      getPostModeration(sensitive, viewer({ mediaDisplay: 'show_all' }))
        .mediaCover
    ).toBeNull()
  })

  it('keeps a label’s cover when the media display shows all', () => {
    expect(
      getPostModeration(
        { sensitive: false, blueskyLabels: [{ val: 'nudity', src: 'author' }] },
        viewer({ labelPrefs: nudityWarn, mediaDisplay: 'show_all' })
      ).mediaCover?.label
    ).toBe('Nudity')
  })

  it('covers every post’s media when the media display hides all', () => {
    expect(
      getPostModeration(
        { sensitive: false, blueskyLabels: [] },
        viewer({ mediaDisplay: 'hide_all' })
      ).mediaCover
    ).toEqual({
      label: 'Media hidden',
      detail: 'Hidden by your media display setting'
    })
  })

  it('hides a sign-in-required post from signed-out viewers only', () => {
    const status = {
      sensitive: false,
      blueskyLabels: [{ val: '!no-unauthenticated', src: 'author' as const }]
    }
    expect(getPostModeration(status, viewer({ signedIn: false })).hidden).toBe(
      true
    )
    expect(getPostModeration(status, viewer()).hidden).toBe(false)
  })
})
