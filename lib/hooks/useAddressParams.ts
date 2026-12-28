'use client'

import { useSearchParams } from 'next/navigation'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'

import {
  type AddressParams,
  pickAddressParams
} from '@/lib/utils/addressParams'

const readAddress = <Name extends string>(names: readonly Name[]) => {
  const params = new URLSearchParams(window.location.search)
  return pickAddressParams(
    Object.fromEntries(
      names.map((name) => {
        const values = params.getAll(name)
        return [name, values.length === 1 ? values[0] : values]
      })
    ),
    names
  )
}

/**
 * A view's filters, kept in the address as query parameters so that a reload,
 * Back and a shared link open the same view. The view loads its own data, so a
 * change replaces the address in place: no navigation and no history entry.
 *
 * `initial` is what the server read (`pickAddressParams`), so the first render
 * matches the server's. `null` removes a parameter; pass it for the default,
 * which the address leaves out. `names` must be a constant.
 */
export const useAddressParams = <Name extends string>(
  names: readonly Name[],
  // Read again from the address on mount, so leaving it out only costs a
  // first render of the defaults.
  initial: AddressParams<Name> = pickAddressParams({}, names)
): [AddressParams<Name>, (changes: Partial<AddressParams<Name>>) => void] => {
  const [params, setParams] = useState(initial)
  const paramsRef = useRef(initial)

  const apply = useCallback(
    (next: AddressParams<Name>) => {
      if (names.every((name) => next[name] === paramsRef.current[name])) return
      paramsRef.current = next
      setParams(next)
    },
    [names]
  )

  // The address can move without this view: Back restores the page as the
  // server first drew it, with an older `initial`, and the section's own link
  // drops the filters.
  const addressSearch = useSearchParams()
  useLayoutEffect(() => {
    apply(readAddress(names))
  }, [addressSearch, apply, names])

  const change = useCallback(
    (changes: Partial<AddressParams<Name>>) => {
      apply({ ...paramsRef.current, ...changes })
      const url = new URL(window.location.href)
      for (const name of names) {
        const value = paramsRef.current[name]
        if (value === null) url.searchParams.delete(name)
        else url.searchParams.set(name, value)
      }
      if (url.href === window.location.href) return
      // A null state, never `history.state`: Next takes a state carrying its
      // own marker for its own write and leaves the router on the old address,
      // which the next `router.refresh()` then puts back.
      window.history.replaceState(null, '', url)
    },
    [apply, names]
  )

  return [params, change]
}
