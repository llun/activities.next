import { displayClientName } from './clientName'

describe('displayClientName', () => {
  it('keeps a plain name', () => {
    expect(displayClientName('Pebble', 'pebble.example')).toBe('Pebble')
  })

  it('falls back to the address for a missing or blank name', () => {
    expect(displayClientName(undefined, 'pebble.example')).toBe(
      'pebble.example'
    )
    expect(displayClientName(' ​‮ ', 'pebble.example')).toBe('pebble.example')
  })

  it('removes direction-changing, zero-width and control characters', () => {
    expect(displayClientName('Peb‮ble⁦‍\u0007 \n App', 'p.example')).toBe(
      'Pebble App'
    )
  })

  it('keeps words apart that a tab or line break separated', () => {
    expect(displayClientName('Pebble\tApp', 'p.example')).toBe('Pebble App')
  })

  it('cuts a long name to 64 characters', () => {
    const name = displayClientName('a'.repeat(200), 'p.example')
    expect(Array.from(name)).toHaveLength(64)
    expect(name.endsWith('…')).toBe(true)
  })
})
