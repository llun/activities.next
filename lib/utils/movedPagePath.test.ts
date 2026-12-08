import { movedPagePath } from '@/lib/utils/movedPagePath'

describe('movedPagePath', () => {
  it('returns the path alone without a query', () => {
    expect(movedPagePath('/saved')).toBe('/saved')
    expect(movedPagePath('/saved', {})).toBe('/saved')
  })

  it('keeps every key and repeated values in order', () => {
    expect(
      movedPagePath('/saved', {
        folder: ['f1', 'f2'],
        max_id: '9',
        x: undefined
      })
    ).toBe('/saved?folder=f1&folder=f2&max_id=9')
  })

  it('encodes values', () => {
    expect(movedPagePath('/saved', { q: 'a b&c' })).toBe('/saved?q=a+b%26c')
  })
})
