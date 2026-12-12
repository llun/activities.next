import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * jsdom renders no CSS, so no component test notices these base rules going
 * away: the visible ring on a focused text link, the solid outline every
 * focused element gets under forced colors (which paints no box shadows, so the
 * kit's shadow rings vanish), and the stop on motion under reduced motion.
 */
const css = readFileSync(
  fileURLToPath(new URL('./globals.css', import.meta.url)),
  'utf8'
).replace(/\/\*[\s\S]*?\*\//g, '')

const block = (pattern: RegExp): string => {
  const match = css.match(pattern)
  expect(match, String(pattern)).not.toBeNull()
  return match?.[1] ?? ''
}

describe('accessibility base rules', () => {
  it('rings a focused text link with a 2px outline in the ring colour', () => {
    const body = block(/\n\s*a:focus-visible\s*\{([^}]*)\}/)
    expect(body).toMatch(/outline:\s*2px solid var\(--ring\)/)
    expect(body).toMatch(/outline-offset:\s*2px/)
  })

  it('outlines every focused control under forced colors, not a hand-over target', () => {
    const body = block(
      /@media \(forced-colors: active\)\s*\{\s*:focus-visible:not\(\[tabindex='-1'\]\)\s*\{([^}]*)\}/
    )
    expect(body).toMatch(/outline:\s*2px solid CanvasText !important/)
  })

  it('stops animations, transitions and smooth scrolling under reduced motion', () => {
    const body = block(
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\*,\s*\*::before,\s*\*::after\s*\{([^}]*)\}/
    )
    expect(body).toMatch(/animation-duration:\s*0\.01ms !important/)
    expect(body).toMatch(/animation-iteration-count:\s*1 !important/)
    expect(body).toMatch(/transition-duration:\s*0\.01ms !important/)
    expect(body).toMatch(/scroll-behavior:\s*auto !important/)
  })
})
