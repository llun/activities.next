import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { SELECTED_BACKGROUND } from '@/lib/components/surface/StatCell'

/**
 * WCAG 2.1 AA (SC 1.4.3) guard for muted secondary text.
 *
 * `text-muted-foreground` renders on the muted-family surfaces
 * (`--muted`/`--secondary`/`--accent`, `--card`, `--popover`, `--background`)
 * all over the app. Historically the light-theme token was `hsl(0 0% 45.1%)`
 * (#737373), which only reached ~4.35:1 on the lightest muted surface
 * (`--muted` #f5f5f5) and so failed the 4.5:1 requirement for normal text. This
 * test recomputes the contrast from the live `app/globals.css` token values so
 * the floor can never silently regress in either theme.
 */

// Strip CSS comments up front so declaration parsing can't be tripped up by
// colons/semicolons/`--token`-like text inside a comment (the light
// --muted-foreground now carries a multi-line rationale comment right above it).
const css = readFileSync(
  fileURLToPath(new URL('./globals.css', import.meta.url)),
  'utf8'
).replace(/\/\*[\s\S]*?\*\//g, '')

const AA_NORMAL = 4.5

type Rgb = [number, number, number]

/** Parse a space-separated `hsl(H S% L%)` string into [h, s(0-1), l(0-1)]. */
const parseHsl = (value: string): [number, number, number] => {
  const match = value.match(/hsl\(\s*([\d.]+)\s+([\d.]+)%\s+([\d.]+)%\s*\)/)
  if (!match) throw new Error(`Not a space-separated hsl() value: ${value}`)
  return [Number(match[1]), Number(match[2]) / 100, Number(match[3]) / 100]
}

const hslToRgb = (h: number, s: number, l: number): Rgb => {
  const c = (1 - Math.abs(2 * l - 1)) * s
  const hp = h / 60
  const x = c * (1 - Math.abs((hp % 2) - 1))
  const [r, g, b] =
    hp < 1
      ? [c, x, 0]
      : hp < 2
        ? [x, c, 0]
        : hp < 3
          ? [0, c, x]
          : hp < 4
            ? [0, x, c]
            : hp < 5
              ? [x, 0, c]
              : [c, 0, x]
  const m = l - c / 2
  return [
    Math.round((r + m) * 255),
    Math.round((g + m) * 255),
    Math.round((b + m) * 255)
  ]
}

const relativeLuminance = ([r, g, b]: Rgb): number => {
  const [rl, gl, bl] = [r, g, b].map((channel) => {
    const c = channel / 255
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * rl + 0.7152 * gl + 0.0722 * bl
}

const contrastRatio = (a: Rgb, b: Rgb): number => {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  const [hi, lo] = la > lb ? [la, lb] : [lb, la]
  return (hi + 0.05) / (lo + 0.05)
}

/** Escape every regex metacharacter (including backslash) in a literal. */
const escapeRegExp = (literal: string): string =>
  literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Extract the flat `--token: value;` declarations of a top-level CSS block. */
const parseBlock = (selector: string): Record<string, string> => {
  const escaped = escapeRegExp(selector)
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))
  if (!match) throw new Error(`Could not find CSS block for ${selector}`)
  const tokens: Record<string, string> = {}
  for (const line of match[1].split(';')) {
    // Anchor to statement start so only real declarations match, never a
    // `--token`-like fragment inside a value.
    const decl = line.match(/^\s*(--[\w-]+)\s*:\s*(.+)/)
    if (decl) tokens[decl[1].trim()] = decl[2].trim()
  }
  return tokens
}

const rgbOf = (tokens: Record<string, string>, name: string): Rgb =>
  hslToRgb(...parseHsl(tokens[name]))

const themes = {
  light: parseBlock(':root'),
  dark: parseBlock('.dark')
} as const

// The muted-family surfaces that muted secondary text actually renders on.
const surfaceTokens = [
  '--background',
  '--card',
  '--popover',
  '--muted',
  '--secondary',
  '--accent'
]

const cases = (['light', 'dark'] as const).flatMap((theme) =>
  surfaceTokens.map((surface) => ({ theme, surface }))
)

describe('muted-foreground contrast (WCAG 2.1 AA SC 1.4.3)', () => {
  it.each(cases)(
    '$theme --muted-foreground on $surface meets 4.5:1',
    ({ theme, surface }) => {
      const tokens = themes[theme]
      const fg = rgbOf(tokens, '--muted-foreground')
      const bg = rgbOf(tokens, surface)
      const ratio = contrastRatio(fg, bg)
      expect(
        ratio,
        `${theme} muted-foreground ${JSON.stringify(fg)} on ${surface} ${JSON.stringify(bg)} = ${ratio.toFixed(3)}:1`
      ).toBeGreaterThanOrEqual(AA_NORMAL)
    }
  )

  it('keeps muted-foreground visibly muted (lighter than the foreground text)', () => {
    // Guard against "fixing" contrast by darkening the token to near-black: the
    // muted color must stay clearly lighter than the primary --foreground.
    const light = themes.light
    const mutedLum = relativeLuminance(rgbOf(light, '--muted-foreground'))
    const foregroundLum = relativeLuminance(rgbOf(light, '--foreground'))
    expect(mutedLum).toBeGreaterThan(foregroundLum + 0.1)
  })
})

describe('avatar-initials contrast (WCAG 2.1 AA SC 1.4.3)', () => {
  // An avatar with no photo draws its initials on --skeleton in light and
  // --input-surface in dark (and on --muted, the shared fallback's default).
  it.each([
    { theme: 'light', surface: '--skeleton' },
    { theme: 'light', surface: '--muted' },
    { theme: 'dark', surface: '--input-surface' },
    { theme: 'dark', surface: '--skeleton' },
    { theme: 'dark', surface: '--muted' }
  ] as const)(
    '$theme --avatar-initials on $surface meets 4.5:1',
    ({ theme, surface }) => {
      const tokens = themes[theme]
      const ratio = contrastRatio(
        rgbOf(tokens, '--avatar-initials'),
        rgbOf(tokens, surface)
      )
      expect(ratio).toBeGreaterThanOrEqual(AA_NORMAL)
    }
  )
})

describe('primary-text contrast (WCAG 2.1 AA SC 1.4.3)', () => {
  // Orange link text — the retired-gear toggle, the gear product-page link —
  // renders on the card and, while its row is hovered, on --muted. --primary
  // itself is only 3.37:1 on the card, which is why --primary-text exists; this
  // recomputes the ratio from the live token values so the split cannot be
  // quietly collapsed back into --primary.
  it.each(cases)(
    '$theme --primary-text on $surface meets 4.5:1',
    ({ theme, surface }) => {
      const tokens = themes[theme]
      const fg = rgbOf(tokens, '--primary-text')
      const bg = rgbOf(tokens, surface)
      const ratio = contrastRatio(fg, bg)
      expect(
        ratio,
        `${theme} primary-text ${JSON.stringify(fg)} on ${surface} ${JSON.stringify(bg)} = ${ratio.toFixed(3)}:1`
      ).toBeGreaterThanOrEqual(AA_NORMAL)
    }
  )

  it.each(['light', 'dark'] as const)(
    'keeps %s primary-text recognisably the brand orange',
    (theme) => {
      // Guard against "fixing" contrast by walking the token to near-black or
      // near-white. The bound has to be on LIGHTNESS, not saturation: in HSL
      // the two are independent, so `hsl(24 95% 15%)` is a near-black brown
      // that keeps the hue, keeps S at 0.95, and clears 4.5:1 on every light
      // surface — it would satisfy a saturation-only guard while no longer
      // reading as the brand colour at all.
      const [hue, saturation, lightness] = parseHsl(
        themes[theme]['--primary-text']
      )
      const [primaryHue, , primaryLightness] = parseHsl(
        themes[theme]['--primary']
      )
      expect(hue).toBe(primaryHue)
      expect(saturation).toBeGreaterThanOrEqual(0.8)
      expect(Math.abs(lightness - primaryLightness)).toBeLessThanOrEqual(0.15)
    }
  )
})

describe('destructive-text contrast (WCAG 2.1 AA SC 1.4.3)', () => {
  // Destructive text and links in dark mode previously used the dark --destructive
  // swatch hsl(0 62.8% 30.6%) (#7F1D1D), which had only ~1.8:1 contrast on
  // dark surfaces (--popover, --card) and was unreadable.
  // --destructive-text in dark mode is tuned to hsl(0 91% 71%) (#F87171) to
  // clear 4.5:1 on every dark surface.
  it('defines --destructive-text in both light and dark themes', () => {
    expect(themes.light['--destructive-text']).toBeDefined()
    expect(themes.dark['--destructive-text']).toBeDefined()
  })

  it.each(surfaceTokens)(
    'dark --destructive-text on %s meets 4.5:1',
    (surface) => {
      const tokens = themes.dark
      const fg = rgbOf(tokens, '--destructive-text')
      const bg = rgbOf(tokens, surface)
      const ratio = contrastRatio(fg, bg)
      expect(
        ratio,
        `dark destructive-text ${JSON.stringify(fg)} on ${surface} ${JSON.stringify(bg)} = ${ratio.toFixed(3)}:1`
      ).toBeGreaterThanOrEqual(AA_NORMAL)
    }
  )

  // Light --destructive-text is the design's Control/Destructive Text #B7282E,
  // darker than the #EF4444 fill token (--destructive), which is only 3.76:1 on
  // white. The fill must NOT be used as the text colour in light mode.
  it.each(surfaceTokens)(
    'light --destructive-text on %s meets 4.5:1',
    (surface) => {
      const tokens = themes.light
      const fg = rgbOf(tokens, '--destructive-text')
      const bg = rgbOf(tokens, surface)
      const ratio = contrastRatio(fg, bg)
      expect(
        ratio,
        `light destructive-text ${JSON.stringify(fg)} on ${surface} ${JSON.stringify(bg)} = ${ratio.toFixed(3)}:1`
      ).toBeGreaterThanOrEqual(AA_NORMAL)
    }
  )

  it('pins the light destructive text (#B7282E) and fill (#EF4444)', () => {
    expect(rgbOf(themes.light, '--destructive-text')).toEqual([183, 40, 46])
    expect(rgbOf(themes.light, '--destructive')).toEqual([239, 68, 68])
  })

  it('keeps dark destructive-text recognisably red', () => {
    const [hue, saturation, lightness] = parseHsl(
      themes.dark['--destructive-text']
    )
    expect(hue).toBe(0)
    expect(saturation).toBeGreaterThanOrEqual(0.8)
    expect(lightness).toBeGreaterThanOrEqual(0.65)
    expect(lightness).toBeLessThanOrEqual(0.8)
  })

  it('preserves dark --destructive fill contrast for white text (>= 9:1)', () => {
    const bg = rgbOf(themes.dark, '--destructive')
    const fg = rgbOf(themes.dark, '--destructive-foreground')
    const ratio = contrastRatio(fg, bg)
    expect(
      ratio,
      `dark destructive fill ${JSON.stringify(bg)} with foreground ${JSON.stringify(fg)} = ${ratio.toFixed(3)}:1`
    ).toBeGreaterThanOrEqual(9.0)
  })
})

describe('like-text contrast (WCAG 2.1 AA SC 1.4.3)', () => {
  // The count beside a liked heart. The heart icon stays red-500; the count uses
  // this token, which the design names separately from the destructive text
  // even though the values match.
  it.each(cases)(
    '$theme --like-text on $surface meets 4.5:1',
    ({ theme, surface }) => {
      const tokens = themes[theme]
      expect(tokens['--like-text']).toBeDefined()
      const fg = rgbOf(tokens, '--like-text')
      const bg = rgbOf(tokens, surface)
      const ratio = contrastRatio(fg, bg)
      expect(
        ratio,
        `${theme} like-text ${JSON.stringify(fg)} on ${surface} ${JSON.stringify(bg)} = ${ratio.toFixed(3)}:1`
      ).toBeGreaterThanOrEqual(AA_NORMAL)
    }
  )

  it.each(['light', 'dark'] as const)(
    'matches the destructive text value in %s (Like Text = #B7282E / #F87171)',
    (theme) => {
      expect(rgbOf(themes[theme], '--like-text')).toEqual(
        rgbOf(themes[theme], '--destructive-text')
      )
    }
  )
})

describe('status tone tokens: success, warning, info (WCAG 2.1 AA SC 1.4.3)', () => {
  // The surface kit's Alert draws its title and icon in `--<tone>-text` on
  // `bg-background`, and on the faint `bg-muted/40` panel when it sits inside a
  // muted frame. `bg-muted/40` is --muted at 40% over --background, so it is
  // composited here the way the browser does.
  const mix = (top: Rgb, bottom: Rgb, alpha: number): Rgb =>
    top.map((channel, i) =>
      Math.round(channel * alpha + bottom[i] * (1 - alpha))
    ) as Rgb

  const tones = ['success', 'warning', 'info'] as const

  const textSurfaces = (theme: 'light' | 'dark') => [
    ...surfaceTokens.map((surface) => ({
      surface,
      rgb: rgbOf(themes[theme], surface)
    })),
    {
      surface: 'bg-muted/40',
      rgb: mix(
        rgbOf(themes[theme], '--muted'),
        rgbOf(themes[theme], '--background'),
        0.4
      )
    }
  ]

  const textCases = (['light', 'dark'] as const).flatMap((theme) =>
    tones.flatMap((tone) =>
      textSurfaces(theme).map(({ surface, rgb }) => ({
        theme,
        tone,
        surface,
        rgb
      }))
    )
  )

  it.each(['light', 'dark'] as const)(
    'defines every status token in the %s theme',
    (theme) => {
      for (const tone of tones) {
        for (const suffix of ['', '-foreground', '-text']) {
          expect(themes[theme][`--${tone}${suffix}`]).toBeDefined()
        }
      }
    }
  )

  it.each(textCases)(
    '$theme --$tone-text on $surface meets 4.5:1',
    ({ theme, tone, surface, rgb }) => {
      const fg = rgbOf(themes[theme], `--${tone}-text`)
      const ratio = contrastRatio(fg, rgb)
      expect(
        ratio,
        `${theme} ${tone}-text ${JSON.stringify(fg)} on ${surface} ${JSON.stringify(rgb)} = ${ratio.toFixed(3)}:1`
      ).toBeGreaterThanOrEqual(AA_NORMAL)
    }
  )

  it.each(
    (['light', 'dark'] as const).flatMap((theme) =>
      tones.map((tone) => ({ theme, tone }))
    )
  )(
    '$theme --$tone-foreground on the --$tone fill meets 4.5:1',
    ({ theme, tone }) => {
      const fg = rgbOf(themes[theme], `--${tone}-foreground`)
      const bg = rgbOf(themes[theme], `--${tone}`)
      const ratio = contrastRatio(fg, bg)
      expect(
        ratio,
        `${theme} ${tone} fill ${JSON.stringify(bg)} with foreground ${JSON.stringify(fg)} = ${ratio.toFixed(3)}:1`
      ).toBeGreaterThanOrEqual(AA_NORMAL)
    }
  )

  it.each(['success', 'warning', 'info'])(
    'maps --color-%s, its foreground and its text to the tokens',
    (tone) => {
      for (const suffix of ['', '-foreground', '-text']) {
        expect(css).toMatch(
          new RegExp(`--color-${tone}${suffix}:\\s*var\\(--${tone}${suffix}\\)`)
        )
      }
    }
  )
})

describe('alert surface tokens (WCAG 2.1 AA SC 1.4.3)', () => {
  // The Alert fills with an opaque `bg-<tone>-surface`; its bold title is
  // --foreground, its description --muted-foreground and its icon the tone's
  // text token.
  const tones = [
    { tone: 'destructive', text: '--destructive-text' },
    { tone: 'success', text: '--success-text' },
    { tone: 'warning', text: '--warning-text' },
    { tone: 'info', text: '--info-text' }
  ] as const

  const cases = (['light', 'dark'] as const).flatMap((theme) =>
    tones.flatMap(({ tone, text }) =>
      (
        [
          ['title', '--foreground'],
          ['description', '--muted-foreground'],
          ['icon', text]
        ] as const
      ).map(([role, token]) => ({ theme, tone, role, token }))
    )
  )

  it.each(['light', 'dark'] as const)(
    'defines every --<tone>-surface in the %s theme',
    (theme) => {
      for (const { tone } of tones) {
        expect(themes[theme][`--${tone}-surface`]).toBeDefined()
      }
    }
  )

  it.each(cases)(
    '$theme $tone-surface: $role ($token) meets 4.5:1',
    ({ theme, tone, role, token }) => {
      const fg = rgbOf(themes[theme], token)
      const bg = rgbOf(themes[theme], `--${tone}-surface`)
      const ratio = contrastRatio(fg, bg)
      expect(
        ratio,
        `${theme} ${tone}-surface ${JSON.stringify(bg)} with ${role} ${token} ${JSON.stringify(fg)} = ${ratio.toFixed(3)}:1`
      ).toBeGreaterThanOrEqual(AA_NORMAL)
    }
  )

  it.each(tones.map(({ tone }) => tone))(
    'maps --color-%s-surface to the token',
    (tone) => {
      expect(css).toMatch(
        new RegExp(`--color-${tone}-surface:\\s*var\\(--${tone}-surface\\)`)
      )
    }
  )
})

describe('selected stat cell (WCAG 2.1 AA SC 1.4.3)', () => {
  // A pressed `StatCell` fills with a tint of --primary MIXED INTO
  // --background, opaque, and its value is --primary-text. Laying
  // `bg-primary/10` over the strip's grey `bg-border` track instead dropped
  // light mode to 3.67:1. The recipe is parsed from the cell's own class, so a
  // change to it changes this check. Composited in sRGB, which is within a
  // rounding step of the oklab mix.
  const recipe = SELECTED_BACKGROUND.match(
    /color-mix\(in_oklab,var\((--[\w-]+)\)_(\d+)%,var\((--[\w-]+)\)\)/
  )

  it('is an opaque mix of two theme tokens', () => {
    expect(recipe, SELECTED_BACKGROUND).not.toBeNull()
  })

  const mixed = (theme: 'light' | 'dark'): Rgb => {
    const [, tint, percent, base] = recipe!
    const weight = Number(percent) / 100
    const top = rgbOf(themes[theme], tint)
    const bottom = rgbOf(themes[theme], base)
    return top.map((channel, i) =>
      Math.round(channel * weight + bottom[i] * (1 - weight))
    ) as Rgb
  }

  it.each(['light', 'dark'] as const)(
    '%s --primary-text on the selected cell fill meets 4.5:1',
    (theme) => {
      const fg = rgbOf(themes[theme], '--primary-text')
      const bg = mixed(theme)
      const ratio = contrastRatio(fg, bg)
      expect(
        ratio,
        `${theme} primary-text ${JSON.stringify(fg)} on selected cell ${JSON.stringify(bg)} = ${ratio.toFixed(3)}:1`
      ).toBeGreaterThanOrEqual(AA_NORMAL)
    }
  )
})

describe('surface-chrome token', () => {
  it('is white at 72 % in light and #141414 at 80 % in dark', () => {
    expect(themes.light['--surface-chrome']).toBe('hsl(0 0% 100% / 0.72)')
    expect(themes.dark['--surface-chrome']).toBe('hsl(0 0% 7.8% / 0.8)')
  })
})

describe('design palette tokens', () => {
  const hex = ([r, g, b]: Rgb) =>
    `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`

  // Control Off is the Switch track when off. It sits past the --input
  // border so an off switch reads as a control.
  it.each([
    ['light', '#858585'],
    ['dark', '#737373']
  ] as const)('--control-off is %s %s', (theme, expected) => {
    expect(hex(rgbOf(themes[theme], '--control-off'))).toBe(expected)
  })

  // Surface Accent is the pale brand tile behind an accent icon (admin stat
  // cards). It is opaque, unlike `bg-primary/10`, which is #FCEFE6 on white.
  it.each([
    ['light', '#fff6f0'],
    ['dark', '#271a11']
  ] as const)('--surface-accent is %s %s', (theme, expected) => {
    expect(hex(rgbOf(themes[theme], '--surface-accent'))).toBe(expected)
  })

  it('draws the dark brand backdrop with the design tints at 60 %', () => {
    const start = css.indexOf('.dark body')
    expect(start).toBeGreaterThan(-1)
    const darkBody = css.slice(start, css.indexOf('@layer utilities', start))
    // Orange #492812 top-left, sky #193543 top-right.
    expect(darkBody).toContain('rgb(73 40 18 / 0.6)')
    expect(darkBody).toContain('rgb(25 53 67 / 0.6)')
  })

  // The glows start at the bottom edge of the top bar, beside the sidebar,
  // so neither translucent surface covers them.
  it('centres the backdrop glows below the top bar, beside the sidebar', () => {
    const start = css.indexOf('body,\n  .app-backdrop {')
    expect(start).toBeGreaterThan(-1)
    const body = css.slice(start, css.indexOf('.dark body', start))
    expect(body).toContain('at var(--backdrop-glow-left) var(--backdrop-top)')
    expect(body).toContain('at var(--backdrop-glow-right) var(--backdrop-top)')
    expect(css).toContain('html:has([data-public-top-bar])')
    expect(css).toContain('html:has([data-mobile-compact-header])')
    expect(css).toContain('html:has([data-app-shell])')
    expect(css).toContain('html:has([data-heatmap-top-bar])')
  })
})

describe('edged control tokens', () => {
  const hex = ([r, g, b]: Rgb) =>
    `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`

  it.each([
    ['light', '#8c8c8c'],
    ['dark', '#6b6b6b']
  ] as const)('--input is %s %s', (theme, expected) => {
    expect(hex(rgbOf(themes[theme], '--input'))).toBe(expected)
  })

  it.each([
    ['light', '#d4d4d4'],
    ['dark', '#3d3d3d']
  ] as const)('--overlay-border is %s %s', (theme, expected) => {
    expect(hex(rgbOf(themes[theme], '--overlay-border'))).toBe(expected)
  })

  // An invalid field's border is the readable red, so it stays a 3:1 control
  // edge in dark mode, where the --destructive fill is under 2:1.
  it.each(['light', 'dark'] as const)(
    '%s invalid field border reaches 3:1 on the background and the card',
    (theme) => {
      const edge = rgbOf(themes[theme], '--destructive-text')
      for (const surface of ['--background', '--card']) {
        expect(
          contrastRatio(edge, rgbOf(themes[theme], surface))
        ).toBeGreaterThanOrEqual(3)
      }
    }
  )

  // The control border is one step darker than the panel hairline (lighter in
  // dark), and the Switch's off track one step past it.
  it.each(['light', 'dark'] as const)(
    '%s orders --border, --input and --control-off by contrast with the page',
    (theme) => {
      const page = rgbOf(themes[theme], '--background')
      const [border, input, controlOff] = [
        '--border',
        '--input',
        '--control-off'
      ].map((name) => contrastRatio(rgbOf(themes[theme], name), page))
      expect(input).toBeGreaterThan(border)
      expect(controlOff).toBeGreaterThan(input)
    }
  )

  // A keycap's bottom edge is a darker shade of its fill.
  it.each(
    (['light', 'dark'] as const).flatMap((theme) =>
      (['primary', 'destructive'] as const).map((tone) => ({ theme, tone }))
    )
  )('$theme --$tone-edge is darker than --$tone', ({ theme, tone }) => {
    const [fill, edge] = [`--${tone}`, `--${tone}-edge`].map((name) =>
      relativeLuminance(rgbOf(themes[theme], name))
    )
    expect(edge).toBeLessThan(fill)
  })

  it.each([
    ['light', 'hsl(240 6% 10% / 0.14)'],
    ['dark', 'hsl(0 0% 0% / 0.55)']
  ] as const)('--control-edge is %s %s', (theme, expected) => {
    expect(themes[theme]['--control-edge']).toBe(expected)
  })

  it('squares panels and gives controls a 2 px corner', () => {
    expect(themes.light['--radius']).toBe('0rem')
    expect(themes.light['--radius-ctl']).toBe('2px')
    for (const step of ['sm', 'md']) {
      expect(css).toMatch(
        new RegExp(`--radius-${step}:\\s*var\\(--radius-ctl\\)`)
      )
    }
    for (const step of ['lg', 'xl', '2xl', '3xl', '4xl']) {
      expect(css).toMatch(new RegExp(`--radius-${step}:\\s*var\\(--radius\\)`))
    }
  })

  it('sets the control height to 36 px, 40 px under a coarse pointer', () => {
    expect(themes.light['--control-h']).toBe('2.25rem')
    expect(css).toMatch(
      /@media \(pointer: coarse\)\s*\{\s*:root\s*\{\s*--control-h:\s*2\.5rem;/
    )
  })
})

describe('fitness heat tokens', () => {
  // The calendar's heat fills are locked by the design; what is free is the
  // numeral drawn on a month cell, which has to clear AA on its own fill. The
  // blocks are read the way `parseBlock` reads any other, but their values are
  // hex, which the design specifies, so they get their own parser.
  const heat = {
    light: parseBlock('.fitness-heat'),
    dark: parseBlock('.dark .fitness-heat')
  } as const

  const hexToRgb = (value: string): Rgb => {
    const match = value.match(/^#([0-9a-f]{6})$/i)
    if (!match) throw new Error(`Not a 6-digit hex colour: ${value}`)
    const n = parseInt(match[1], 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }

  const levels = [0, 1, 2, 3, 4] as const
  const heatRgb = (theme: 'light' | 'dark', name: string) =>
    hexToRgb(heat[theme][name])

  it.each([
    ['light', ['#f2f3f4', '#c3e6c7', '#93cd9f', '#6ab07b', '#428656']],
    ['dark', ['#26272b', '#2f6b47', '#4c9a68', '#7fcb98', '#b6ebc6']]
  ] as const)('pins the locked %s heat fills', (theme, fills) => {
    expect(levels.map((level) => heat[theme][`--heat-${level}`])).toEqual(fills)
  })

  it.each([
    ['light', '#c9ccd1'],
    ['dark', '#4a4c52']
  ] as const)('pins the %s upcoming outline', (theme, outline) => {
    expect(heat[theme]['--heat-upcoming']).toBe(outline)
  })

  const pairs = (['light', 'dark'] as const).flatMap((theme) =>
    levels.map((level) => ({ theme, level }))
  )

  it.each(pairs)(
    '$theme --heat-$level-fg on --heat-$level meets 4.5:1',
    ({ theme, level }) => {
      const fg = heatRgb(theme, `--heat-${level}-fg`)
      const bg = heatRgb(theme, `--heat-${level}`)
      const ratio = contrastRatio(fg, bg)
      expect(
        ratio,
        `${theme} heat ${level} numeral ${JSON.stringify(fg)} on ${JSON.stringify(bg)} = ${ratio.toFixed(3)}:1`
      ).toBeGreaterThanOrEqual(AA_NORMAL)
    }
  )

  // Intensity is the only thing a fill says, so the two ends of the ramp have to
  // stay clearly apart.
  it.each(['light', 'dark'] as const)(
    '%s keeps Heat 0 visibly apart from Heat 4',
    (theme) => {
      const ratio = contrastRatio(
        heatRgb(theme, '--heat-0'),
        heatRgb(theme, '--heat-4')
      )
      expect(ratio).toBeGreaterThanOrEqual(3)
    }
  )

  // Month day numbers are read, so the upcoming muted numeral must stay legible
  // on the page it sits on even though the cell itself is outlined and disabled.
  it.each(['light', 'dark'] as const)(
    '%s muted numerals on an upcoming cell meet 4.5:1 on the page',
    (theme) => {
      const ratio = contrastRatio(
        rgbOf(themes[theme], '--muted-foreground'),
        rgbOf(themes[theme], '--background')
      )
      expect(ratio).toBeGreaterThanOrEqual(AA_NORMAL)
    }
  )
})

describe('fitness motion tokens', () => {
  it.each(['--fitness-fade-start', '--fitness-fade-end'])(
    'registers %s so the edge fade can transition',
    (name) => {
      expect(css).toMatch(
        new RegExp(`@property ${name}\\s*\\{[^}]*syntax:\\s*'<number>'`)
      )
    }
  )
})

describe('@theme utility mappings', () => {
  // Tailwind v4 emits a `bg-<name>` / `text-<name>` utility only for a
  // `--color-<name>` in @theme; without it the class compiles to no rule at all.
  it.each([
    'control-off',
    'like-text',
    'like-icon',
    'bookmark-icon',
    'repost-icon',
    'reply-icon',
    'surface-chrome',
    'surface-accent',
    'control-edge',
    'primary-edge',
    'destructive-edge',
    'primary-fill',
    'primary-fill-hover',
    'destructive-fill',
    'destructive-fill-hover',
    'input-surface',
    'overlay-border'
  ])('maps --color-%s to its token', (name) => {
    expect(css).toMatch(new RegExp(`--color-${name}:\\s*var\\(--${name}\\)`))
  })
})

describe('text on a fill (WCAG 2.1 AA SC 1.4.3)', () => {
  // White text reaches only 3.52:1 on the brand orange and 3.76:1 on the light
  // red, so a fill that carries a label is the darker -fill token, and its
  // hover is darker still (an alpha of the fill over white would lighten it
  // back under the floor).
  const WHITE: Rgb = [255, 255, 255]
  const fills = (['light', 'dark'] as const).flatMap((theme) =>
    [
      '--primary-fill',
      '--primary-fill-hover',
      '--destructive-fill',
      '--destructive-fill-hover'
    ].map((fill) => ({ theme, fill }))
  )

  it.each(fills)('$theme white on $fill meets 4.5:1', ({ theme, fill }) => {
    const ratio = contrastRatio(WHITE, rgbOf(themes[theme], fill))
    expect(ratio, `${fill} = ${ratio.toFixed(3)}:1`).toBeGreaterThanOrEqual(
      AA_NORMAL
    )
  })

  it.each(['light', 'dark'] as const)(
    '%s --primary-foreground is white, the text the fills are tuned for',
    (theme) => {
      expect(rgbOf(themes[theme], '--primary-foreground')).toEqual(WHITE)
    }
  )

  it.each(['light', 'dark'] as const)(
    'keeps %s --primary-fill the brand hue',
    (theme) => {
      const [hue] = parseHsl(themes[theme]['--primary-fill'])
      const [brandHue] = parseHsl(themes[theme]['--primary'])
      expect(hue).toBe(brandHue)
    }
  )

  it.each(
    (['light', 'dark'] as const).flatMap((theme) =>
      (['primary', 'destructive'] as const).map((tone) => ({ theme, tone }))
    )
  )(
    '$theme --$tone-edge is darker than --$tone-fill and its hover, so the keycap edge still reads',
    ({ theme, tone }) => {
      const edge = rgbOf(themes[theme], `--${tone}-edge`)
      for (const name of [`--${tone}-fill`, `--${tone}-fill-hover`]) {
        const fill = rgbOf(themes[theme], name)
        expect(relativeLuminance(edge)).toBeLessThan(relativeLuminance(fill))
        expect(contrastRatio(fill, edge)).toBeGreaterThanOrEqual(1.3)
      }
    }
  )
})

describe('control boundaries (WCAG 2.1 AA SC 1.4.11)', () => {
  // A field's border and an off switch's track are what say "this is a
  // control", so each clears 3:1 against the surfaces a control sits on.
  const controlCases = (['light', 'dark'] as const).flatMap((theme) =>
    ['--input', '--control-off'].flatMap((token) =>
      ['--background', '--card', '--popover'].map((surface) => ({
        theme,
        token,
        surface
      }))
    )
  )

  it.each(controlCases)(
    '$theme $token on $surface meets 3:1',
    ({ theme, token, surface }) => {
      const ratio = contrastRatio(
        rgbOf(themes[theme], token),
        rgbOf(themes[theme], surface)
      )
      expect(ratio, `${ratio.toFixed(3)}:1`).toBeGreaterThanOrEqual(3)
    }
  )
})

describe('post action icons (WCAG 2.1 AA SC 1.4.11)', () => {
  // The bookmark, repost and reply icons are oklch; convert through OKLab to
  // sRGB (the CSS Color 4 matrices) to measure them as graphics on the page
  // and the card, where they rest. On the --muted hover tint they come out a
  // little under 3:1 in light mode, which the docs say.
  const oklchToRgb = (value: string): Rgb => {
    const match = value.match(/oklch\(\s*([\d.]+)%\s+([\d.]+)\s+([\d.]+)\s*\)/)
    if (!match) throw new Error(`Not an oklch() value: ${value}`)
    const l = Number(match[1]) / 100
    const c = Number(match[2])
    const h = (Number(match[3]) * Math.PI) / 180
    const a = c * Math.cos(h)
    const b = c * Math.sin(h)
    const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3
    const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3
    const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3
    const linear = [
      4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
      -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
      -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_
    ]
    return linear.map((channel) => {
      const clamped = Math.min(1, Math.max(0, channel))
      const gamma =
        clamped <= 0.0031308
          ? 12.92 * clamped
          : 1.055 * clamped ** (1 / 2.4) - 0.055
      return Math.round(gamma * 255)
    }) as Rgb
  }

  it.each(
    (['light', 'dark'] as const).flatMap((theme) =>
      ['--bookmark-icon', '--repost-icon', '--reply-icon'].flatMap((token) =>
        ['--background', '--card'].map((surface) => ({
          theme,
          token,
          surface
        }))
      )
    )
  )('$theme $token on $surface meets 3:1', ({ theme, token, surface }) => {
    const ratio = contrastRatio(
      oklchToRgb(themes[theme][token]),
      rgbOf(themes[theme], surface)
    )
    expect(ratio, `${ratio.toFixed(3)}:1`).toBeGreaterThanOrEqual(3)
  })
})

describe('link colour (WCAG 2.1 AA SC 1.4.3)', () => {
  // Links in post bodies, bios and policies render on the page, the card and,
  // while their row is hovered, --muted. The dark values are oklch and checked
  // by eye against the design; the light ones are pinned here.
  it.each(
    ['--link-color', '--link-color-hover'].flatMap((token) =>
      surfaceTokens.map((surface) => ({ token, surface }))
    )
  )('light $token on $surface meets 4.5:1', ({ token, surface }) => {
    const ratio = contrastRatio(
      rgbOf(themes.light, token),
      rgbOf(themes.light, surface)
    )
    expect(ratio, `${ratio.toFixed(3)}:1`).toBeGreaterThanOrEqual(AA_NORMAL)
  })
})
