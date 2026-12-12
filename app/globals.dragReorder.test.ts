import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * Guards for the drag-to-reorder rules in app/globals.css.
 *
 * `startDragReorder` (lib/components/drag-reorder) marks rows with `data-drag`
 * and re-renders nothing, so how a drag looks, and whether a finger can drag at
 * all, is decided by these rules alone. jsdom renders no CSS, so no component
 * test can notice one of them disappearing.
 */

// Strip comments first so a rule quoted in a rationale comment cannot match.
const css = readFileSync(
  fileURLToPath(new URL('./globals.css', import.meta.url)),
  'utf8'
).replace(/\/\*[\s\S]*?\*\//g, '')

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The declarations of the rule whose selector list is exactly `selector`. */
const blockOf = (selector: string): string => {
  const match = css.match(
    new RegExp(`(?:^|[};{])\\s*${escape(selector)}\\s*\\{([^}]*)\\}`)
  )
  if (!match) throw new Error(`Could not find CSS block for ${selector}`)
  return match[1]
}

describe('drag-to-reorder rules in globals.css', () => {
  it('lifts the dragged row over the others on an opaque, outlined, shadowed surface', () => {
    const applied = blockOf("[data-drag-id][data-drag='lifted']")
      .match(/@apply ([^;]+);/)?.[1]
      .split(/\s+/)

    // Opaque, because the rows it passes over must not show through it.
    expect(applied).toEqual([
      'relative',
      'z-10',
      'bg-popover',
      'shadow-lg',
      'ring-1',
      'ring-overlay-border'
    ])
  })

  it('slides the other rows out of the way only when motion is welcome', () => {
    const motionSafe = css.match(
      /@media \(prefers-reduced-motion: no-preference\) \{\s*\[data-drag-id\]\[data-drag='sliding'\] \{([^}]*)\}\s*\}/
    )

    expect(motionSafe?.[1]).toMatch(/transition:\s*transform\s+150ms/)
    // And nowhere outside that query.
    expect(css.match(/\[data-drag='sliding'\]/g)).toHaveLength(1)
  })

  it('turns the browser gestures off on a handle, so a finger drags instead of scrolling', () => {
    const handle = blockOf('[data-drag-handle]')

    expect(handle).toMatch(/touch-action:\s*none;/)
    expect(handle).toMatch(/cursor:\s*grab;/)
  })

  it('shows the grabbing cursor on the dragged row and on its handle', () => {
    const grabbing = blockOf(
      "[data-drag-id][data-drag='lifted'],\n  [data-drag-handle][data-drag='lifted']"
    )

    expect(grabbing).toMatch(/cursor:\s*grabbing;/)
  })
})
