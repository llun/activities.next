// The kit's two-tone keyboard focus ring (a 2px page-coloured gap, then a 2px
// ring), with a solid system outline under forced colors, where box shadows are
// not painted. The shared Button, Select and Checkbox draw the same ring; a
// hand-built control that cannot use them takes this class.
export const FOCUS_RING_CLASS =
  'outline-none focus-visible:outline-none focus-visible:shadow-[0_0_0_2px_var(--background),0_0_0_4px_var(--ring)] forced-colors:focus-visible:[outline-style:solid] forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-[CanvasText]'
