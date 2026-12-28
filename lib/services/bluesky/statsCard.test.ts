import {
  STATS_CARD_ALT_PREFIX,
  buildStatsCardAlt,
  getStatsCardContent,
  isStatsCardImage
} from '@/lib/services/bluesky/statsCard'
import type { StatusFitnessFile } from '@/lib/types/domain/statusFitnessFile'

const OCT_8_2026 = Date.UTC(2026, 9, 8, 7, 30)

const ride = (
  overrides: Partial<StatusFitnessFile> = {}
): StatusFitnessFile => ({
  id: 'fitness-1',
  fileName: 'morning.fit',
  fileType: 'fit',
  mimeType: 'application/vnd.ant.fit',
  bytes: 100,
  url: '/api/v1/fitness-files/fitness-1',
  processingStatus: 'completed',
  totalDistanceMeters: 42_712,
  totalDurationSeconds: 6600,
  movingTimeSeconds: 5880,
  elevationGainMeters: 486,
  activityType: 'ride',
  activityStartTime: OCT_8_2026,
  ...overrides
})

const content = (
  fitness: StatusFitnessFile | undefined,
  text = 'Morning loop by the river\n\nLovely morning.'
) =>
  getStatsCardContent({
    fitness,
    text,
    createdAt: Date.UTC(2026, 9, 9),
    domain: 'social.example'
  })

describe('getStatsCardContent', () => {
  it('shows a ride as its sport, title, four figures, date and domain', () => {
    expect(content(ride())).toEqual({
      sport: 'Ride',
      titles: ['Morning loop by the river'],
      figures: [
        {
          label: 'Distance',
          parts: [{ text: '42.7' }, { text: 'km', unit: true }],
          spoken: '42.7 km'
        },
        {
          label: 'Moving time',
          parts: [
            { text: '1' },
            { text: 'h', unit: true },
            { text: '38' },
            { text: 'm', unit: true }
          ],
          spoken: '1 h 38 m'
        },
        {
          label: 'Climbing',
          parts: [{ text: '486' }, { text: 'm', unit: true }],
          spoken: '486 m'
        },
        {
          label: 'Avg speed',
          parts: [{ text: '26.2' }, { text: 'km/h', unit: true }],
          spoken: '26.2 km/h'
        }
      ],
      date: 'Thu 8 Oct 2026',
      domain: 'social.example'
    })
  })

  it('gives a run its pace', () => {
    const card = content(
      ride({
        activityType: 'run',
        totalDistanceMeters: 10_000,
        movingTimeSeconds: 2920,
        totalDurationSeconds: 2950,
        elevationGainMeters: 40
      })
    )
    expect(card?.sport).toBe('Run')
    expect(card?.figures.map((entry) => entry.label)).toEqual([
      'Distance',
      'Moving time',
      'Climbing',
      'Avg pace'
    ])
    expect(card?.figures[1].spoken).toBe('48 m 40 s')
    expect(card?.figures[3].parts).toEqual([
      { text: '4:52' },
      { text: '/km', unit: true }
    ])
  })

  it('leaves out climbing for a swim, and for an activity that recorded none', () => {
    const swim = content(
      ride({
        activityType: 'swim',
        totalDistanceMeters: 1500,
        movingTimeSeconds: 1800,
        elevationGainMeters: 3
      })
    )
    expect(swim?.sport).toBe('Swimming')
    expect(swim?.figures.map((entry) => entry.label)).toEqual([
      'Distance',
      'Moving time',
      'Avg pace'
    ])
    // Swimmers count per 100 m; the whole unit is drawn small.
    expect(swim?.figures[2].parts).toEqual([
      { text: '2:00' },
      { text: '/100 m', unit: true }
    ])
    expect(
      content(ride({ elevationGainMeters: undefined }))?.figures.map(
        (entry) => entry.label
      )
    ).toEqual(['Distance', 'Moving time', 'Avg speed'])
  })

  it('leaves out a zero minor part of the time', () => {
    expect(content(ride({ movingTimeSeconds: 7200 }))?.figures[1].spoken).toBe(
      '2 h'
    )
    expect(content(ride({ movingTimeSeconds: 1800 }))?.figures[1].spoken).toBe(
      '30 m'
    )
    expect(content(ride({ movingTimeSeconds: 45 }))?.figures[1].spoken).toBe(
      '45 s'
    )
  })

  it('names the elapsed time "Time" when no moving time was recorded', () => {
    const card = content(ride({ movingTimeSeconds: undefined }))
    expect(card?.figures[1]).toMatchObject({
      label: 'Time',
      spoken: '1 h 50 m'
    })
  })

  it('gives no card to an activity without a distance, or not processed yet', () => {
    expect(content(undefined)).toBeNull()
    expect(content(ride({ totalDistanceMeters: 0 }))).toBeNull()
    expect(content(ride({ totalDistanceMeters: undefined }))).toBeNull()
    expect(content(ride({ processingStatus: 'processing' }))).toBeNull()
    expect(content(ride({ processingStatus: 'failed' }))).toBeNull()
  })

  it('takes the title from the post, then the file description', () => {
    expect(content(ride(), '🚴 **Hill** repeats')?.titles).toEqual([
      'Hill repeats'
    ])
    expect(
      content(ride({ description: 'From the head unit' }), '')?.titles
    ).toEqual(['From the head unit'])
    expect(content(ride(), '')?.titles).toEqual([])
    expect(content(ride(), 'Cafe\u0301 ride')?.titles).toEqual(['Café ride'])
    // Emoji the font cannot draw are taken out rather than losing the title.
    expect(content(ride(), 'Morning ride ☀️ with 👩🏽‍🚀 and 🇳🇱')?.titles).toEqual([
      'Morning ride with and'
    ])
    // A subdivision flag's tag letters go with it; ©, ® and ™ stay.
    expect(
      content(
        ride(),
        'Lap \u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F} of Café© Ride™'
      )?.titles
    ).toEqual(['Lap of Café© Ride™'])
    expect(content(ride({ description: 'Desc' }), '🚴 🎉')?.titles).toEqual([
      'Desc'
    ])
  })

  it('dates the card by the activity start, else the post', () => {
    expect(content(ride({ activityStartTime: undefined }))?.date).toBe(
      'Fri 9 Oct 2026'
    )
    expect(
      content(ride({ activityStartTime: Date.UTC(2026, 8, 8, 7) }))?.date
    ).toBe('Tue 8 Sep 2026')
  })
})

describe('buildStatsCardAlt', () => {
  it('reads the card out, starting with the prefix', () => {
    const card = content(ride())!
    expect(buildStatsCardAlt(card, 'Morning loop by the river')).toBe(
      'Stats card: Ride, Morning loop by the river. Distance 42.7 km, ' +
        'moving time 1 h 38 m, climbing 486 m, avg speed 26.2 km/h. ' +
        'Thu 8 Oct 2026, social.example.'
    )
    expect(buildStatsCardAlt(card, null)).toMatch(
      /^Stats card: Ride\. Distance 42\.7 km/
    )
  })
})

describe('isStatsCardImage', () => {
  it('knows a card by its alt text', () => {
    const size = { width: 1200, height: 675 }
    expect(
      isStatsCardImage({
        alt: `${STATS_CARD_ALT_PREFIX}Ride.`,
        aspectRatio: size
      })
    ).toBe(true)
    // A photo whose alt text happens to start the same way is not one.
    expect(
      isStatsCardImage({
        alt: `${STATS_CARD_ALT_PREFIX}my bike`,
        aspectRatio: { width: 4, height: 3 }
      })
    ).toBe(false)
    expect(isStatsCardImage({ alt: `${STATS_CARD_ALT_PREFIX}Ride.` })).toBe(
      false
    )
    expect(isStatsCardImage({ alt: 'A photo' })).toBe(false)
    expect(isStatsCardImage({})).toBe(false)
    expect(isStatsCardImage(null)).toBe(false)
    expect(isStatsCardImage(undefined)).toBe(false)
  })
})
