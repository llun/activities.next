/** Query parameters by name; null where the address names none. */
export type AddressParams<Name extends string> = Record<Name, string | null>

/** `?range=`, which the Training and Records pages keep theirs in. */
export const RANGE_ADDRESS_PARAMS = ['range'] as const

/**
 * The parameters a page keeps its view in, as a server page reads them from
 * its `searchParams`. A repeated parameter names none, as in
 * `useAddressParams`. The values are the reader's to type: check each against
 * what the page offers before using it.
 */
export const pickAddressParams = <Name extends string>(
  searchParams: Record<string, string | string[] | undefined>,
  names: readonly Name[]
): AddressParams<Name> =>
  Object.fromEntries(
    names.map((name) => {
      const value = searchParams[name]
      return [name, typeof value === 'string' && value !== '' ? value : null]
    })
  ) as AddressParams<Name>
