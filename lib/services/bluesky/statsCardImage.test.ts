import { writeFile } from 'node:fs/promises'
import sharp from 'sharp'

import type { StatsCardContent } from '@/lib/services/bluesky/statsCard'
import {
  STATS_CARD_HEIGHT,
  STATS_CARD_WIDTH,
  buildStatsCardSvg,
  renderStatsCard
} from '@/lib/services/bluesky/statsCardImage'

const card = (overrides: Partial<StatsCardContent> = {}): StatsCardContent => ({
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
      parts: [{ text: '26.1' }, { text: 'km/h', unit: true }],
      spoken: '26.1 km/h'
    }
  ],
  date: 'Thu 8 Oct 2026',
  domain: 'social.example',
  ...overrides
})

// Set STATS_CARD_PREVIEW_DIR to look at the cards this file draws.
const preview = async (name: string, png: Buffer) => {
  const dir = process.env.STATS_CARD_PREVIEW_DIR
  if (dir) await writeFile(`${dir}/${name}.png`, png)
}

describe('renderStatsCard', () => {
  it('draws a 1200×675 PNG with every piece of text as paths', async () => {
    const { png, alt } = await renderStatsCard(card())
    await preview('ride', png)

    const metadata = await sharp(png).metadata()
    expect(metadata).toMatchObject({
      format: 'png',
      width: STATS_CARD_WIDTH,
      height: STATS_CARD_HEIGHT
    })
    expect(alt).toBe(
      'Stats card: Ride, Morning loop by the river. Distance 42.7 km, ' +
        'moving time 1 h 38 m, climbing 486 m, avg speed 26.1 km/h. ' +
        'Thu 8 Oct 2026, social.example.'
    )

    // No <text>: the production image has no fonts to draw it with.
    const { svg } = await buildStatsCardSvg(card())
    expect(svg).not.toMatch(/<text/)
    expect(svg.match(/<path /g)?.length).toBeGreaterThan(10)
  })

  it('draws the first title its font can draw in full, else none', async () => {
    await expect(
      buildStatsCardSvg(card({ titles: ['ปั่นเช้า', 'Zürich – Łódź'] }))
    ).resolves.toMatchObject({ title: 'Zürich – Łódź' })
    for (const title of [
      'Утренний заезд',
      'Πρωινή βόλτα',
      'Đạp xe buổi sáng'
    ]) {
      await expect(
        buildStatsCardSvg(card({ titles: [title] }))
      ).resolves.toMatchObject({ title })
    }

    const untitled = card({ titles: ['ปั่นเช้า'] })
    await expect(buildStatsCardSvg(untitled)).resolves.toMatchObject({
      title: null
    })
    const { png, alt } = await renderStatsCard(untitled)
    await preview('untitled', png)
    expect(alt).toMatch(/^Stats card: Ride\. Distance/)
  })

  it('cuts a long title to one line, and keeps the whole title in the alt', async () => {
    const long =
      'A very long ride title that keeps going past the edge of the card and further still'
    const { svg, title, drawnTitle } = await buildStatsCardSvg(
      card({ titles: [long] })
    )
    expect(title).toBe(long)
    expect(drawnTitle).toMatch(/^A very long ride title .*…$/)
    expect(drawnTitle!.length).toBeLessThan(long.length)
    const { png, alt } = await renderStatsCard(card({ titles: [long] }))
    await preview('long-title', png)
    expect(alt).toContain(long)
    expect(svg).toContain('<path')
  })

  // The furthest right any drawn text reaches: path data is coordinate pairs
  // (M, L, Q, C and Z), so every other number is an x.
  const textXs = (svg: string) =>
    [...svg.matchAll(/<path [^>]*\bd="([^"]*)"/g)].map(([, data]) =>
      (data.match(/-?\d+(?:\.\d+)?/g) ?? [])
        .map(Number)
        .filter((_, index) => index % 2 === 0)
    )
  const rightmostText = (svg: string) => {
    const xs = textXs(svg).flat()
    expect(xs.length).toBeGreaterThan(0)
    return Math.max(...xs)
  }

  it('keeps oversized figures and a long domain inside the card', async () => {
    const wide = await buildStatsCardSvg(
      card({
        figures: card().figures.map((entry) => ({
          ...entry,
          parts: [{ text: '12345.6' }, { text: 'km/h', unit: true }]
        }))
      })
    )
    const longDomain = await buildStatsCardSvg(
      card({ domain: `${'very-long-subdomain.'.repeat(4)}example.com` })
    )
    // The text column ends 72px before the card's right edge.
    expect(rightmostText(wide.svg)).toBeLessThanOrEqual(STATS_CARD_WIDTH - 72)
    expect(rightmostText(longDomain.svg)).toBeLessThanOrEqual(
      STATS_CARD_WIDTH - 72
    )
    // The footer is drawn last: the date, then the domain right of it.
    const [date, domain] = textXs(longDomain.svg).slice(-2)
    expect(Math.min(...domain)).toBeGreaterThan(Math.max(...date))
  })

  it('draws three figures, oversized figures and a long domain as PNGs', async () => {
    const { png } = await renderStatsCard(
      card({
        sport: 'Swimming',
        figures: [
          {
            label: 'Distance',
            parts: [{ text: '1.50' }, { text: 'km', unit: true }],
            spoken: '1.50 km'
          },
          {
            label: 'Moving time',
            parts: [
              { text: '30' },
              { text: 'm', unit: true },
              { text: '0' },
              { text: 's', unit: true }
            ],
            spoken: '30 m 0 s'
          },
          {
            label: 'Avg pace',
            parts: [{ text: '20:00' }, { text: '/km', unit: true }],
            spoken: '20:00 /km'
          }
        ]
      })
    )
    await preview('swim', png)
    const { png: wide } = await renderStatsCard(
      card({
        figures: card().figures.map((entry) => ({
          ...entry,
          parts: [{ text: '12345.6' }, { text: 'km/h', unit: true }]
        }))
      })
    )
    await preview('wide', wide)
    const { png: longDomain } = await renderStatsCard(
      card({ domain: `${'very-long-subdomain.'.repeat(4)}example.com` })
    )
    await preview('long-domain', longDomain)
    expect((await sharp(wide).metadata()).width).toBe(STATS_CARD_WIDTH)
  })
})
