/**
 * Whether a keydown belongs to an input method that is still composing
 * (Japanese, Chinese, Thai…), where Enter picks a word. Takes the native event.
 * Safari ends the composition before that Enter's keydown, so `isComposing` is
 * already false there and only the legacy key code 229 still tells.
 */
export const isImeKeyDown = (
  event: Pick<globalThis.KeyboardEvent, 'isComposing' | 'keyCode'>
): boolean => event.isComposing || event.keyCode === 229
