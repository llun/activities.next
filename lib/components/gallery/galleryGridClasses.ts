// Gallery grids take their columns from the width of the column they sit in,
// not the viewport: a grid in the 680px public profile column and one in the
// 1120px Gallery section must not both jump to six columns at `lg`. Each grid
// sits inside a `GALLERY_GRID_CONTAINER` element and reads its width through
// container queries.
export const GALLERY_GRID_CONTAINER = '@container'

// Photo grids: 3-up, 4-up from a 512px column, 5-up from 768px and 6-up from
// 896px (the wide Gallery column). Shared with the skeletons that stand in for
// it, so a page does not reflow when the photos arrive.
export const GALLERY_GRID_CLASSES =
  'grid grid-cols-3 gap-1 @lg:grid-cols-4 @lg:gap-1.5 @3xl:grid-cols-5 @4xl:grid-cols-6'

// Subject cards carry a name and a scientific name under the photo, so they
// run one step wider: 2-up on a phone, 3-up from 448px, 4-up from 672px and
// 5-up from 896px.
export const GALLERY_SUBJECT_GRID_CLASSES =
  'grid grid-cols-2 gap-2 @md:grid-cols-3 @md:gap-3 @2xl:grid-cols-4 @4xl:grid-cols-5'
