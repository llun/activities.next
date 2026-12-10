/**
 * The width of `PublicShell`'s reading column, shared by its top bar, content
 * column and footer so the three stay aligned. Below `md` all three span the
 * viewport, like the full-bleed mobile feeds. From `md` up the column is the
 * narrow 680px reading width, except on an activity page (an element with
 * `data-activity-page` anywhere in the shell), whose figures, map and charts
 * are laid out for the signed-in content width (`max-w-content`).
 */
export const PUBLIC_COLUMN_WIDTH_CLASS =
  'max-w-[680px] max-md:max-w-none md:group-has-[[data-activity-page]]/shell:max-w-content'
