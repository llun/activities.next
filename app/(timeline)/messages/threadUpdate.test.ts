import type { StatusNote } from '@/lib/types/domain/status'

import { getArrivedStatuses, mergeNewestPage } from './threadUpdate'

const status = (id: string, actorId = 'ada') =>
  ({ id, actorId, type: 'Note' }) as StatusNote
const thread = (ids: string[], nextMaxStatusId: string | null = null) => ({
  statuses: ids.map((id) => status(id)),
  nextMaxStatusId
})
const ids = (statuses: { id: string }[]) => statuses.map(({ id }) => id)

describe('mergeNewestPage', () => {
  it('keeps older loaded messages and their cursor under the new page', () => {
    const next = mergeNewestPage(
      thread(['4', '3', '2', '1'], 'before-1'),
      thread(['5', '4', '3'], '3')
    )
    expect(ids(next.statuses)).toEqual(['5', '4', '3', '2', '1'])
    expect(next.nextMaxStatusId).toBe('before-1')
  })

  it('drops a message deleted inside the stretch the page covers', () => {
    const next = mergeNewestPage(
      thread(['4', '3', '2', '1'], 'before-1'),
      thread(['4', '2'], '2')
    )
    expect(ids(next.statuses)).toEqual(['4', '2', '1'])
  })

  it('takes the page alone when it is the whole conversation', () => {
    const next = mergeNewestPage(thread(['3', '2', '1']), thread(['3', '2']))
    expect(ids(next.statuses)).toEqual(['3', '2'])
  })

  it('takes the page alone when it no longer reaches what was loaded', () => {
    const next = mergeNewestPage(thread(['2', '1']), thread(['9', '8'], '8'))
    expect(ids(next.statuses)).toEqual(['9', '8'])
    expect(next.nextMaxStatusId).toBe('8')
  })
})

describe('getArrivedStatuses', () => {
  it("is other people's messages that were not loaded yet", () => {
    expect(
      ids(
        getArrivedStatuses(
          [status('1')],
          [status('4'), status('3', 'me'), status('2'), status('1')],
          'me'
        )
      )
    ).toEqual(['4', '2'])
  })

  it('leaves out one older than everything loaded', () => {
    expect(
      getArrivedStatuses(
        [status('3'), status('2')],
        [status('2'), status('1')],
        'me'
      )
    ).toEqual([])
  })
})
