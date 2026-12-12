/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Popover, PopoverContent, PopoverTrigger } from './popover'

describe('Popover', () => {
  beforeEach(() => {
    // Radix Popper observes its content's size; jsdom has no ResizeObserver.
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: vi.fn().mockImplementation(function () {
        return {
          disconnect: vi.fn(),
          observe: vi.fn(),
          unobserve: vi.fn()
        }
      })
    })
  })

  afterEach(() => {
    cleanup()
    Reflect.deleteProperty(globalThis, 'ResizeObserver')
  })

  it('opens from its trigger and closes on Escape', () => {
    render(
      <Popover>
        <PopoverTrigger>Open</PopoverTrigger>
        <PopoverContent>Panel body</PopoverContent>
      </Popover>
    )
    expect(screen.queryByText('Panel body')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(screen.getByText('Panel body')).toBeInTheDocument()

    fireEvent.keyDown(screen.getByText('Panel body'), { key: 'Escape' })
    expect(screen.queryByText('Panel body')).not.toBeInTheDocument()
  })

  it('draws the content as a flat overlay: rounded-none, border-overlay-border, and no shadow', () => {
    render(
      <Popover open>
        <PopoverTrigger>Open</PopoverTrigger>
        <PopoverContent>Panel body</PopoverContent>
      </Popover>
    )
    const content = screen.getByText('Panel body')
    expect(content).toHaveAttribute('data-slot', 'popover-content')
    expect(content).toHaveClass('rounded-none', 'border-overlay-border')
    expect(content).not.toHaveClass('rounded-md')
    expect(content).not.toHaveClass('shadow-md')
  })

  it('renders content that is open on mount', () => {
    render(
      <Popover open>
        <PopoverTrigger>Open</PopoverTrigger>
        <PopoverContent className="w-auto">Always open</PopoverContent>
      </Popover>
    )
    expect(screen.getByText('Always open')).toHaveClass('w-auto')
  })

  it('keeps the fade but drops the zoom and slide under reduced motion', () => {
    render(
      <Popover open>
        <PopoverTrigger>Open</PopoverTrigger>
        <PopoverContent>Panel body</PopoverContent>
      </Popover>
    )
    const content = screen.getByText('Panel body')

    // The opacity fades stay.
    expect(content).toHaveClass(
      'data-[state=open]:fade-in-0',
      'data-[state=closed]:fade-out-0'
    )
    // Every movement the popover animates has a reduced-motion override.
    expect(content).toHaveClass(
      'motion-reduce:data-[state=open]:zoom-in-100',
      'motion-reduce:data-[state=closed]:zoom-out-100',
      'motion-reduce:data-[side=bottom]:slide-in-from-top-0',
      'motion-reduce:data-[side=left]:slide-in-from-right-0',
      'motion-reduce:data-[side=right]:slide-in-from-left-0',
      'motion-reduce:data-[side=top]:slide-in-from-bottom-0'
    )
  })
})
