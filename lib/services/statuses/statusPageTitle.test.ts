import type { EditableStatus } from '@/lib/types/domain/status'

import { getFirstWords, getStatusPageTitle } from './statusPageTitle'

const HOST = 'llun.test'
const author = { name: 'Alice Runner', username: 'alice', domain: HOST }

const getTitle = (
  status: Record<string, unknown>,
  options: Partial<Parameters<typeof getStatusPageTitle>[0]> = {}
) =>
  getStatusPageTitle({
    status: {
      type: 'Note',
      text: '',
      summary: '',
      tags: [],
      attachments: [],
      isLocalActor: true,
      ...status
    } as unknown as EditableStatus,
    author,
    host: HOST,
    isSensitive: false,
    ...options
  })

const media = (mediaType: string, name = '') => ({
  mediaType,
  url: `https://${HOST}/file`,
  name
})

describe('getFirstWords', () => {
  it('keeps a text that fits', () => {
    expect(getFirstWords(' Morning\n run ')).toBe('Morning run')
    expect(getFirstWords('a'.repeat(60))).toBe('a'.repeat(60))
  })

  it('cuts at a word, without its trailing punctuation', () => {
    const start = 'A long ride along the river and back over the old bridge'
    expect(getFirstWords(`${start}, then home for coffee`)).toBe(`${start}…`)
  })

  it('keeps the word that ends exactly where the room does', () => {
    const start = `${'word '.repeat(11)}four`
    expect(Array.from(start)).toHaveLength(59)
    expect(getFirstWords(`${start} more`)).toBe(`${start}…`)
  })

  it.each([
    { description: 'text without spaces', character: '走' },
    { description: 'emoji, never in half', character: '🏃' }
  ])('cuts $description by code point', ({ character }) => {
    expect(getFirstWords(character.repeat(80))).toBe(`${character.repeat(59)}…`)
  })
})

describe('getStatusPageTitle', () => {
  it('is the name and the words, without markup or custom emoji codes', () => {
    expect(
      getTitle(
        { text: 'Hi @sam@remote.test, **great** run :blobrun: at 10:30:45' },
        { author: { ...author, name: 'Alice :verified:' } }
      )
    ).toMatch(/^Alice: Hi @sam(@remote\.test)?, great run at 10:30:45$/)
  })

  it('falls back to the handle for an author without a name', () => {
    expect(
      getTitle({ text: 'Hello' }, { author: { ...author, name: null } })
    ).toBe('@alice@llun.test: Hello')
  })

  it('uses the content warning alone', () => {
    expect(
      getTitle(
        { text: 'The ending', summary: 'Film talk' },
        { isSensitive: true }
      )
    ).toBe('Alice Runner: Film talk')
  })

  it('says nothing of a sensitive post', () => {
    expect(getTitle({ text: 'Words' }, { isSensitive: true })).toBeNull()
    expect(
      getTitle({ attachments: [media('image/webp')] }, { isSensitive: true })
    ).toBeNull()
  })

  it.each([
    [
      'one photo',
      { attachments: [media('image/webp', 'A private alt')] },
      'Photo'
    ],
    [
      'several photos',
      { attachments: [media('image/webp'), media('image/png')] },
      '2 photos'
    ],
    ['a video', { attachments: [media('video/mp4')] }, 'Video'],
    ['a recording', { attachments: [media('audio/mpeg')] }, 'Audio'],
    [
      'mixed media',
      { attachments: [media('image/webp'), media('video/mp4')] },
      'Media'
    ],
    [
      'an activity, its route map aside',
      {
        fitness: { activityType: 'running' },
        attachments: [media('image/webp')]
      },
      'Running'
    ],
    ['a poll', { type: 'Poll' }, 'Poll']
  ])('names %s without text', (_description, status, label) => {
    expect(getTitle(status)).toBe(`Alice Runner: ${label}`)
  })

  it('has no title for a post with nothing to name', () => {
    expect(getTitle({})).toBeNull()
  })
})
