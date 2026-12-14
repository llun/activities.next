/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'

import { FocalPointPicker } from './focal-point-picker'

const Harness = ({
  initial = null,
  onChange = () => {}
}: {
  initial?: { x: number; y: number } | null
  onChange?: (focus: { x: number; y: number }) => void
}) => {
  const [value, setValue] = useState(initial)
  return (
    <FocalPointPicker
      src="https://activities.local/files/a.jpg"
      value={value}
      onChange={(focus) => {
        setValue(focus)
        onChange(focus)
      }}
    />
  )
}

const target = () => screen.getByTestId('focal-point-target')
const marker = () => screen.getByTestId('focal-point-marker')

// jsdom lays nothing out: give the target a 200x100 box at (10, 20).
const layOut = () =>
  vi.spyOn(target(), 'getBoundingClientRect').mockReturnValue({
    left: 10,
    top: 20,
    width: 200,
    height: 100,
    right: 210,
    bottom: 120,
    x: 10,
    y: 20,
    toJSON: () => ({})
  })

describe('FocalPointPicker', () => {
  it('starts at the centre when the photo has no focal point', () => {
    render(<Harness />)

    expect(marker().style.left).toBe('50%')
    expect(marker().style.top).toBe('50%')
    expect(target()).toHaveAccessibleName(
      'Focal point, 50% from the left and 50% from the top'
    )
    expect(
      screen.getByRole('button', { name: 'Reset to center' })
    ).toBeDisabled()
  })

  it('shows a stored focal point where it is', () => {
    render(<Harness initial={{ x: -0.5, y: 0.5 }} />)

    expect(marker().style.left).toBe('25%')
    expect(marker().style.top).toBe('25%')
  })

  it('moves the marker to where the photo is clicked, in Mastodon’s -1..1 with y up', () => {
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    layOut()

    // A quarter across and a quarter down.
    fireEvent.click(target(), { clientX: 60, clientY: 45, detail: 1 })

    expect(onChange).toHaveBeenCalledWith({ x: -0.5, y: 0.5 })
    expect(marker().style.left).toBe('25%')
    expect(marker().style.top).toBe('25%')
  })

  it('ignores the position-less click that Enter or Space fires', () => {
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    layOut()

    fireEvent.click(target(), { clientX: 0, clientY: 0, detail: 0 })

    expect(onChange).not.toHaveBeenCalled()
  })

  it('nudges with the arrow keys, further with Shift, and stops at the edge', () => {
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)

    fireEvent.keyDown(target(), { key: 'ArrowRight' })
    expect(onChange).toHaveBeenLastCalledWith({ x: 0.05, y: 0 })
    fireEvent.keyDown(target(), { key: 'ArrowUp', shiftKey: true })
    expect(onChange).toHaveBeenLastCalledWith({ x: 0.05, y: 0.2 })
    expect(target()).toHaveAccessibleName(
      'Focal point, 53% from the left and 40% from the top'
    )

    for (let i = 0; i < 10; i += 1) {
      fireEvent.keyDown(target(), { key: 'ArrowDown', shiftKey: true })
    }
    expect(onChange).toHaveBeenLastCalledWith({ x: 0.05, y: -1 })
  })

  it('puts the marker back in the centre with Reset to center', () => {
    const onChange = vi.fn()
    render(<Harness initial={{ x: 0.4, y: -0.6 }} onChange={onChange} />)

    fireEvent.click(screen.getByRole('button', { name: 'Reset to center' }))

    expect(onChange).toHaveBeenCalledWith({ x: 0, y: 0 })
    expect(marker().style.left).toBe('50%')
  })
  it('moves the point from typed percents, which work where a screen reader keeps the arrow keys', () => {
    const onChange = vi.fn()
    render(<Harness initial={{ x: 0.5, y: 0.5 }} onChange={onChange} />)
    const fromLeft = screen.getByLabelText('From left')
    const fromTop = screen.getByLabelText('From top')
    expect(fromLeft).toHaveValue(75)
    expect(fromTop).toHaveValue(25)

    fireEvent.change(fromLeft, { target: { value: '30' } })
    expect(onChange).toHaveBeenLastCalledWith({ x: -0.4, y: 0.5 })
    expect(marker().style.left).toBe('30%')

    fireEvent.change(fromTop, { target: { value: '90' } })
    expect(onChange).toHaveBeenLastCalledWith({ x: -0.4, y: -0.8 })
    expect(marker().style.top).toBe('90%')

    // Clearing a field to retype it does not move the point to an edge, and
    // leaving it shows the point again.
    onChange.mockClear()
    fireEvent.change(fromLeft, { target: { value: '' } })
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.blur(fromLeft)
    expect(fromLeft).toHaveValue(30)

    // Past the edge stops at the edge.
    fireEvent.change(fromTop, { target: { value: '140' } })
    expect(onChange).toHaveBeenLastCalledWith({ x: -0.4, y: -1 })
  })

  it('keeps the typed fields in step with moves made on the photo', () => {
    render(<Harness />)
    fireEvent.keyDown(target(), { key: 'ArrowRight' })
    expect(screen.getByLabelText('From left')).toHaveValue(53)
    expect(screen.getByLabelText('From top')).toHaveValue(50)
  })
})
