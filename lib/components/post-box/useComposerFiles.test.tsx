/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { createEvent, fireEvent, render, screen } from '@testing-library/react'

import {
  ComposerDropOverlay,
  getPastedFiles,
  useComposerFiles
} from './useComposerFiles'

const photo = (name: string) => new File([name], name, { type: 'image/png' })
const paste = (files: File[], text = '') =>
  getPastedFiles({
    files,
    getData: (type) => (type === 'text/plain' ? text : '')
  })

describe('getPastedFiles', () => {
  it('takes a pasted photo', () => {
    const heron = photo('heron.png')
    expect(paste([heron])).toEqual([heron])
  })

  it('lets text win over a picture of itself', () => {
    expect(paste([photo('image.png')], 'Total\t12\r\nDone\t3')).toEqual([])
  })

  it('takes files copied with their names or paths as the text', () => {
    const files = [photo('heron.png'), photo('egret 2.png')]
    expect(paste(files, 'heron.png\negret 2.png')).toEqual(files)
    expect(paste(files, '/home/me/heron.png\n/home/me/egret 2.png')).toEqual(
      files
    )
  })

  it('names copied pictures apart, so a second one is not the same file', () => {
    vi.useFakeTimers({ now: 1000 })
    const [first] = paste([photo('image.png')])
    vi.setSystemTime(2000)
    const [second] = paste([photo('image.png')])
    vi.useRealTimers()
    expect(first.name).toBe('image-1000.png')
    expect(second.name).toBe('image-2000.png')
    expect(second.type).toBe('image/png')
  })
})

describe('useComposerFiles', () => {
  const onFiles = vi.fn()
  const Composer = ({ enabled = true }: { enabled?: boolean }) => {
    const { isDragging, fileHandlers } = useComposerFiles({ enabled, onFiles })
    return (
      <>
        <form aria-label="Composer" {...fileHandlers}>
          <ComposerDropOverlay show={isDragging} label="Drop here" />
          <p>Inside</p>
        </form>
        <p>Outside</p>
      </>
    )
  }
  const files = [photo('heron.png')]
  const fileDrag = () => ({ files, types: ['Files'], dropEffect: 'none' })

  beforeEach(() => vi.clearAllMocks())

  it('shows where to drop until the files are dropped or taken away', () => {
    render(<Composer />)
    const form = screen.getByRole('form')
    const inside = screen.getByText('Inside')
    fireEvent.dragEnter(form, { dataTransfer: fileDrag() })
    fireEvent.dragEnter(inside, { dataTransfer: fileDrag() })
    fireEvent.dragLeave(form, { dataTransfer: fileDrag() })
    expect(screen.getByText('Drop here')).toBeInTheDocument()
    fireEvent.dragLeave(inside, { dataTransfer: fileDrag() })
    expect(screen.queryByText('Drop here')).not.toBeInTheDocument()

    fireEvent.dragEnter(form, { dataTransfer: fileDrag() })
    fireEvent.drop(form, { dataTransfer: fileDrag() })
    expect(screen.queryByText('Drop here')).not.toBeInTheDocument()
    expect(onFiles).toHaveBeenCalledWith(files)
  })

  it('refuses a drop while it takes no files, without leaving the page', () => {
    render(<Composer enabled={false} />)
    const form = screen.getByRole('form')
    fireEvent.dragEnter(form, { dataTransfer: fileDrag() })
    expect(screen.queryByText('Drop here')).not.toBeInTheDocument()
    // false: the browser does not open the file over the page.
    expect(fireEvent.drop(form, { dataTransfer: fileDrag() })).toBe(false)
    expect(onFiles).not.toHaveBeenCalled()
  })

  it('leaves dragged text and drops elsewhere to the browser', () => {
    render(<Composer />)
    const form = screen.getByRole('form')
    const text = { files: [], types: ['text/plain'] }
    fireEvent.dragEnter(form, { dataTransfer: text })
    expect(screen.queryByText('Drop here')).not.toBeInTheDocument()
    expect(fireEvent.drop(form, { dataTransfer: text })).toBe(true)

    const outside = screen.getByText('Outside')
    const drop = createEvent.drop(outside, { dataTransfer: fileDrag() })
    fireEvent(outside, drop)
    expect(drop.defaultPrevented).toBe(false)
    expect(onFiles).not.toHaveBeenCalled()
  })
})
