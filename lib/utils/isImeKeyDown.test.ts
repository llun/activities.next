import { isImeKeyDown } from './isImeKeyDown'

describe('isImeKeyDown', () => {
  it.each([
    ['a composing key', { isComposing: true, keyCode: 13 }, true],
    [
      "Safari's key after the composition",
      { isComposing: false, keyCode: 229 },
      true
    ],
    ['a plain Enter', { isComposing: false, keyCode: 13 }, false]
  ])('%s', (_name, event, expected) => {
    expect(isImeKeyDown(event)).toBe(expected)
  })
})
