/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { Dialog, DialogContent, DialogTitle } from './dialog'
import { RadioGroup, RadioGroupItem } from './radio-group'
import { Switch } from './switch'

describe('touch targets of the shared controls', () => {
  it('grows the dialog close button to 44px', () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Title</DialogTitle>
        </DialogContent>
      </Dialog>
    )
    expect(screen.getByRole('button', { name: 'Close' })).toHaveClass(
      'pointer-coarse:size-11'
    )
  })

  it('gives a switch a 44px hit area around its drawn track', () => {
    render(<Switch aria-label="Toggle" />)
    // `relative` anchors the hit area to the control, not the row around it.
    expect(screen.getByRole('switch', { name: 'Toggle' })).toHaveClass(
      'relative',
      'pointer-coarse:after:absolute',
      'pointer-coarse:after:-inset-x-[7px]',
      'pointer-coarse:after:-inset-y-3.5'
    )
  })

  it('gives a radio a 44 x 36px hit area reaching less above than below', () => {
    render(
      <RadioGroup aria-label="Choice">
        <RadioGroupItem value="a" aria-label="A" />
      </RadioGroup>
    )
    expect(screen.getByRole('radio', { name: 'A' })).toHaveClass(
      'relative',
      'pointer-coarse:after:absolute',
      'pointer-coarse:after:-inset-x-[15px]',
      'pointer-coarse:after:-top-2',
      'pointer-coarse:after:-bottom-3.5'
    )
  })
})
