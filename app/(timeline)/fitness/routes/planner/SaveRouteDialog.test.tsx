/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'

import { SaveRouteDialog } from '@/app/(timeline)/fitness/routes/planner/SaveRouteDialog'
import { createDeferred } from '@/lib/testing/deferred'

const renderDialog = (
  props: Partial<Parameters<typeof SaveRouteDialog>[0]> = {}
) => {
  const onSave = vi.fn().mockResolvedValue(undefined)
  const onOpenChange = vi.fn()
  render(
    <SaveRouteDialog
      open
      initialName="River loop"
      initialDescription=""
      error={null}
      onOpenChange={onOpenChange}
      onSave={onSave}
      {...props}
    />
  )
  return { onSave, onOpenChange }
}

describe('SaveRouteDialog', () => {
  it('starts from the given name and saves trimmed values', async () => {
    const { onSave } = renderDialog()
    expect(screen.getByLabelText('Route name')).toHaveValue('River loop')
    expect(screen.getByLabelText('Route name')).toHaveAttribute(
      'maxLength',
      '255'
    )
    expect(screen.getByLabelText('Description')).toHaveAttribute(
      'maxLength',
      '2000'
    )

    fireEvent.change(screen.getByLabelText('Description'), {
      target: { value: '  Along the river  ' }
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save route' }))
    })

    expect(onSave).toHaveBeenCalledWith({
      name: 'River loop',
      description: 'Along the river'
    })
  })

  it('cannot save without a name', () => {
    renderDialog({ initialName: '' })

    expect(screen.getByRole('button', { name: 'Save route' })).toBeDisabled()
  })

  it('shows Saving… and blocks the buttons while it saves', async () => {
    const saving = createDeferred<void>()
    renderDialog({ onSave: () => saving.promise })

    fireEvent.click(screen.getByRole('button', { name: 'Save route' }))

    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    await act(async () => saving.resolve())
    expect(screen.getByRole('button', { name: 'Save route' })).toBeEnabled()
  })

  it('shows a failed save', () => {
    renderDialog({ error: 'Failed to save the route.' })

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Failed to save the route.'
    )
  })

  it('closes on Cancel', () => {
    const { onOpenChange } = renderDialog()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
