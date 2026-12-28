import { enableFetchMocks } from 'jest-fetch-mock'

import {
  dropListPlace,
  readListPlace,
  saveListPlace
} from '@/lib/components/posts/listPlaces'

import {
  block,
  follow,
  mute,
  switchActor,
  unblock,
  unfollow,
  unmute,
  updateFollowPreferences
} from './accounts'
import { createFilter, deleteFilter, updateFilter } from './filters'
import { forgetListPlaces } from './listPlaceChanges'
import { addListAccounts, removeListAccounts, updateList } from './lists'
import { clearAllOfflineData } from './offline'

enableFetchMocks()

const targetActorId = 'https://local.example/users/author'
const list = {
  listId: 'list-1',
  title: 'Runners',
  repliesPolicy: 'list',
  exclusive: false
} as Parameters<typeof updateList>[0]
const filter = {
  title: 'Spoilers',
  context: ['home'],
  filterAction: 'hide',
  keywords: []
} as unknown as Parameters<typeof createFilter>[0]

const isKept = () => readListPlace('entry', 'list', null) !== null

// A list kept for Back would still show what the viewer just hid.
describe('lists kept for Back', () => {
  beforeEach(() => {
    fetchMock.resetMocks()
    saveListPlace('entry', 'list', {
      viewerId: null,
      feeds: {},
      state: null,
      scroll: { scrollY: 0, anchors: [] }
    })
  })

  afterEach(() => forgetListPlaces())

  it.each([
    ['a block', () => block({ targetActorId })],
    ['an unblock', () => unblock({ targetActorId })],
    ['a mute', () => mute({ targetActorId })],
    ['an unmute', () => unmute({ targetActorId })],
    ['an unfollow', () => unfollow({ targetActorId })],
    ['a profile switch', () => switchActor({ actorId: targetActorId })],
    [
      'hiding reposts',
      () => updateFollowPreferences({ targetActorId, reblogs: false })
    ],
    ['a changed custom feed', () => updateList(list)],
    [
      'people added to a custom feed',
      () => addListAccounts({ listId: 'list-1', accountIds: ['1'] })
    ],
    [
      'people taken off a custom feed',
      () => removeListAccounts({ listId: 'list-1', accountIds: ['1'] })
    ],
    ['a new filter', () => createFilter(filter)],
    ['a changed filter', () => updateFilter('1', filter)],
    ['a deleted filter', () => deleteFilter('1')]
  ])('are dropped after %s, and kept when it fails', async (_, change) => {
    fetchMock.mockResponse(JSON.stringify({}), { status: 500 })
    await change().catch(() => null)
    expect(isKept()).toBe(true)

    fetchMock.mockResponse(JSON.stringify({}), { status: 200 })
    await change()
    expect(isKept()).toBe(false)
  })

  it('stay after a follow, which hides nothing', async () => {
    fetchMock.mockResponse(JSON.stringify({}), { status: 200 })
    await follow({ targetActorId })
    expect(isKept()).toBe(true)
  })

  it('stay when only post alerts change', async () => {
    fetchMock.mockResponse(JSON.stringify({}), { status: 200 })
    await updateFollowPreferences({ targetActorId, notify: true })
    expect(isKept()).toBe(true)
    dropListPlace('entry', 'list')
  })

  it('are dropped with the data a sign-out clears', async () => {
    await clearAllOfflineData()
    expect(isKept()).toBe(false)
  })
})
