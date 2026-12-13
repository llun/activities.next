import { getProfileDialogName } from './profileDialogName'

describe('getProfileDialogName', () => {
  it('removes the shortcodes the actor defines, with or without colons in the tag', () => {
    expect(
      getProfileDialogName(
        'Ana :wave: Runner :bike:',
        [{ name: ':wave:' }, { name: 'bike' }],
        'ana'
      )
    ).toBe('Ana Runner')
  })

  it('keeps a colon run that is not one of the actor emoji', () => {
    expect(getProfileDialogName('Open 10:30:00', [], 'open')).toBe(
      'Open 10:30:00'
    )
  })

  it('falls back to the username when nothing is left', () => {
    expect(getProfileDialogName(':wave:', [{ name: ':wave:' }], 'ana')).toBe(
      'ana'
    )
    expect(getProfileDialogName(null, [], 'ana')).toBe('ana')
  })
})
