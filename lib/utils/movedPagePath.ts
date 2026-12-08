export type PageSearchParams = Record<string, string | string[] | undefined>

/**
 * The new address of a page that moved: `path` plus the old address's query,
 * in the shape Next hands a page its `searchParams` (a repeated key is an
 * array). Every key is kept, in order, so `/bookmarks?folder=f1` lands on
 * `/saved?folder=f1`.
 */
export const movedPagePath = (
  path: string,
  searchParams: PageSearchParams = {}
): string => {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(searchParams)) {
    if (value === undefined) continue
    for (const entry of Array.isArray(value) ? value : [value]) {
      query.append(key, entry)
    }
  }
  const search = query.toString()
  return search ? `${path}?${search}` : path
}
