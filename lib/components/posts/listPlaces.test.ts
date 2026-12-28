import {
  forgetListPlaces,
  updateListPlaces
} from '@/lib/client/listPlaceChanges'
import { createListedStatus } from '@/lib/testing/statusRows'
import type { Attachment } from '@/lib/types/domain/attachment'

import {
  type ListPlace,
  MAX_PLACE_AGE_MS,
  dropListPlace,
  readListPlace,
  saveListPlace
} from './listPlaces'

const VIEWER = 'https://local.example/users/viewer'

const place = (
  names: string[],
  overrides: Partial<ListPlace<unknown>> = {}
): ListPlace<unknown> => {
  const statuses = names.map((name) => createListedStatus(name))
  return {
    viewerId: VIEWER,
    feeds: { main: { statuses, cursor: statuses.at(-1)?.id ?? null } },
    state: null,
    scroll: { scrollY: 0, anchors: [] },
    ...overrides
  }
}

const texts = (entryKey: string, listKey = 'list') =>
  readListPlace(entryKey, listKey, VIEWER)?.feeds.main.statuses.map((status) =>
    'text' in status ? status.text : null
  )

describe('list places', () => {
  beforeEach(() => forgetListPlaces())

  it('finds a place by its history entry and list only', () => {
    saveListPlace('e1', 'list', place(['a']))
    expect(texts('e1')).toEqual(['a'])
    expect(texts('e2')).toBeUndefined()
    expect(texts('e1', 'other')).toBeUndefined()

    dropListPlace('e1', 'list')
    expect(texts('e1')).toBeUndefined()
  })

  it('gives a place to the profile it was kept for only', () => {
    saveListPlace('e1', 'list', place(['a']))
    expect(
      readListPlace('e1', 'list', 'https://local.example/users/other')
    ).toBeNull()
    expect(readListPlace('e1', 'list', null)).toBeNull()
  })

  it('ignores a place left more than half an hour ago', () => {
    vi.useFakeTimers()
    try {
      saveListPlace('e1', 'list', place(['a']))
      vi.advanceTimersByTime(MAX_PLACE_AGE_MS)
      expect(texts('e1')).toEqual(['a'])
      // A change to one of its posts does not make it newer.
      updateListPlaces('https://local.example/statuses/a', (target) => target)
      vi.advanceTimersByTime(1)
      expect(texts('e1')).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
    expect(MAX_PLACE_AGE_MS).toBe(30 * 60 * 1000)
  })

  it('keeps the newest places within its bounds', () => {
    for (let index = 0; index < 12; index += 1) {
      saveListPlace(`e${index}`, 'list', place([`${index}`]))
    }
    expect(texts('e1')).toBeUndefined()
    expect(texts('e2')).toEqual(['2'])
    expect(texts('e11')).toEqual(['11'])

    const long = Array.from({ length: 1200 }, (_, index) => `${index}`)
    saveListPlace('long', 'list', place(long))
    expect(texts('e11')).toBeUndefined()
    expect(texts('long')).toHaveLength(1200)
  })

  it('applies a change to every kept list', () => {
    saveListPlace('e1', 'list', place(['a', 'b']))
    saveListPlace('e2', 'list', place(['b']))
    updateListPlaces('https://local.example/statuses/b', (target) => ({
      ...target,
      text: 'edited'
    }))
    expect(texts('e1')).toEqual(['a', 'edited'])
    expect(texts('e2')).toEqual(['edited'])
  })

  it('takes a deleted post out, with its media, and steps the cursor back', () => {
    const deletedId = 'https://local.example/statuses/b'
    const attachments = [
      { id: '1', statusId: deletedId },
      { id: '2', statusId: 'https://local.example/statuses/a' }
    ] as Attachment[]
    saveListPlace('e1', 'list', place(['a', 'b'], { attachments }))
    saveListPlace('e2', 'list', place(['b']))
    updateListPlaces(deletedId, null)

    expect(texts('e1')).toEqual(['a'])
    const kept = readListPlace('e1', 'list', VIEWER)
    expect(kept?.feeds.main.cursor).toBe('https://local.example/statuses/a')
    expect(kept?.attachments?.map(({ id }) => id)).toEqual(['2'])
    // Nothing left to page on from, so that list starts over.
    expect(readListPlace('e2', 'list', VIEWER)).toBeNull()
  })
})
