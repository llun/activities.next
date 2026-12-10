import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * jsdom renders no CSS, so no component test notices this rule going away:
 * a section heading or an alert that takes focus only to hand over the
 * reading position (the activity page after a route Retry) must draw no
 * focus ring, since it is not a control.
 */
const css = readFileSync(
  fileURLToPath(new URL('./globals.css', import.meta.url)),
  'utf8'
).replace(/\/\*[\s\S]*?\*\//g, '')

describe('focus hand-over targets', () => {
  it('draws no ring on a heading or alert focused to hand over the reading position', () => {
    const match = css.match(
      /\[data-slot='section'\] :is\(h2, h3, h4\)\[tabindex='-1'\]:focus,\s*\[data-slot='alert'\]\[tabindex='-1'\]:focus\s*\{([^}]*)\}/
    )
    expect(match).not.toBeNull()
    expect(match?.[1]).toMatch(/outline:\s*none/)
  })
})
