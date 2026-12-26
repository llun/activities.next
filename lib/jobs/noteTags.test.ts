import { BaseNote } from '@/lib/activities/note'
import { Database } from '@/lib/database/types'

import {
  normalizeHashtagName,
  planNoteTags,
  storePlannedTags
} from './noteTags'

describe('normalizeHashtagName', () => {
  it('accepts names Mastodon accepts', () => {
    expect(normalizeHashtagName('می‌خواهم')).toEqual('#می‌خواهم')
    expect(normalizeHashtagName('#می‌خواهم')).toEqual('#می‌خواهم')
    expect(normalizeHashtagName('_foo')).toEqual('#_foo')
    expect(normalizeHashtagName('foo_bar')).toEqual('#foo_bar')
    expect(normalizeHashtagName('コード・ラボ')).toEqual('#コード・ラボ')
    expect(normalizeHashtagName('a1')).toEqual('#a1')
    expect(normalizeHashtagName('1a')).toEqual('#1a')
  })

  it('rejects names that end in a separator or have no letter', () => {
    expect(normalizeHashtagName('foo·')).toEqual('')
    expect(normalizeHashtagName('foo・')).toEqual('')
    expect(normalizeHashtagName('foo‌')).toEqual('')
    expect(normalizeHashtagName('12_')).toEqual('')
    expect(normalizeHashtagName('12345')).toEqual('')
    expect(normalizeHashtagName('')).toEqual('')
    expect(normalizeHashtagName('#')).toEqual('')
  })

  it('strips characters outside the allowed set like Mastodon', () => {
    expect(normalizeHashtagName('foo-bar')).toEqual('#foobar')
    expect(normalizeHashtagName('##foo')).toEqual('#foo')
    expect(normalizeHashtagName('#foo#bar')).toEqual('#foobar')
    // "²" is not a decimal digit, so it is removed rather than kept.
    expect(normalizeHashtagName('x²')).toEqual('#x')
    expect(normalizeHashtagName('²')).toEqual('')
  })

  it('uses the same character classes as Mastodon', () => {
    // [[:alpha:]] is \p{Alphabetic}: Roman numerals and circled letters count.
    expect(normalizeHashtagName('Ⅻ')).toEqual('#Ⅻ')
    expect(normalizeHashtagName('ⅰⅱ')).toEqual('#ⅰⅱ')
    expect(normalizeHashtagName('Ⓐbc')).toEqual('#Ⓐbc')
    // Marks other than the Thai ones are stripped (virama, combining acute and
    // enclosing circle), and so is connector punctuation that is not `_`.
    expect(normalizeHashtagName('हिन्दी')).toEqual('#हिनदी')
    expect(normalizeHashtagName('a‿b')).toEqual('#ab')
    expect(normalizeHashtagName('x\u20DD')).toEqual('#x')
    // Only the separators `·`, `・` and ZWNJ cannot end a name.
    expect(normalizeHashtagName('1_1')).toEqual('#1_1')
    expect(normalizeHashtagName('foo_')).toEqual('#foo_')
    expect(normalizeHashtagName('foo·')).toEqual('')
  })

  it('composes a decomposed name, so it is the tag its composed form is', () => {
    expect(normalizeHashtagName('cafe\u0301')).toEqual('#caf\u00e9')
    expect(normalizeHashtagName('Eisvo\u0308gel')).toEqual('#Eisv\u00f6gel')
    // No composed form exists, so the mark is stripped as Mastodon does.
    expect(normalizeHashtagName('q\u0301a')).toEqual('#qa')
  })

  it('stays fast on very long and adversarial names', () => {
    const started = performance.now()
    expect(normalizeHashtagName('a'.repeat(1_000_000))).toEqual('')
    expect(normalizeHashtagName('1'.repeat(1_000_000))).toEqual('')
    expect(normalizeHashtagName('-'.repeat(1_000_000))).toEqual('')
    expect(normalizeHashtagName(`${'_'.repeat(250)}·`)).toEqual('')
    expect(normalizeHashtagName(`1${'_·'.repeat(120)}·`)).toEqual('')
    expect(performance.now() - started).toBeLessThan(5000)
  })

  it('also validates the folded name, as Mastodon does', () => {
    // "ŀ" (U+0140) is alphabetic, but folds to "l·", which ends in a separator.
    expect(normalizeHashtagName('abcŀ')).toEqual('')
    expect(normalizeHashtagName('#fooŀ')).toEqual('')
    expect(normalizeHashtagName('ŀabc')).toEqual('#ŀabc')
    // The fold runs on the raw name before invalid characters are stripped.
    expect(normalizeHashtagName('محمدﷺ')).toEqual('#محمدﷺ')
    // Greek ano teleia (U+0387) folds to a middle dot, which cannot end a name.
    expect(normalizeHashtagName('abc·')).toEqual('')
    expect(normalizeHashtagName('aͺ')).not.toEqual('')
  })
})

describe('planNoteTags', () => {
  const note = (tag: unknown[]) => ({ tag }) as unknown as BaseNote

  it('keeps an http(s) hashtag href and drops any other', () => {
    const planned = planNoteTags(
      note([
        { type: 'Hashtag', name: '#one', href: 'https://x.test/tags/one' },
        { type: 'Hashtag', name: '#two', href: 'javascript:alert(1)' },
        { type: 'Hashtag', name: '#three', href: 'not a url' },
        { type: 'Hashtag', name: '#four' }
      ])
    )
    expect(planned.map((tag) => [tag.name, tag.value])).toEqual([
      ['#one', 'https://x.test/tags/one'],
      ['#two', ''],
      ['#three', ''],
      ['#four', '']
    ])
  })

  it('keeps one tag for every spelling the counters and pages count as one', () => {
    const planned = planNoteTags(
      note(
        [
          '#\uff46\uff4f\uff4f',
          '#foo',
          '#FOO',
          '#Eisvögel',
          '#eisvo\u0308gel'
        ].map((name) => ({ type: 'Hashtag', name }))
      )
    )
    expect(planned.map((tag) => tag.name)).toEqual([
      '#\uff46\uff4f\uff4f',
      '#Eisvögel'
    ])
  })
})

describe('storePlannedTags', () => {
  it('returns hashtag names in planned order whatever order the inserts finish', async () => {
    // The first insert is the slowest, as can happen on a PostgreSQL pool.
    const delays: Record<string, number> = { '#one': 30, '#two': 0 }
    const createTag = vi.fn(async ({ name }: { name: string }) => {
      await new Promise((resolve) => setTimeout(resolve, delays[name] ?? 0))
    })
    const database = { createTag } as unknown as Database

    const stored = await storePlannedTags({
      database,
      statusId: 'status-1',
      tags: [
        { name: '#one', value: '', type: 'hashtag' },
        { name: ':emoji:', value: 'https://example.com/e.png', type: 'emoji' },
        { name: '#two', value: '', type: 'hashtag' }
      ]
    })

    expect(stored).toEqual(['#one', '#two'])
  })

  it('leaves out a tag that could not be stored', async () => {
    const createTag = vi.fn(async ({ name }: { name: string }) => {
      if (name === '#bad') throw new Error('boom')
    })
    const database = { createTag } as unknown as Database

    const stored = await storePlannedTags({
      database,
      statusId: 'status-1',
      tags: [
        { name: '#bad', value: '', type: 'hashtag' },
        { name: '#good', value: '', type: 'hashtag' }
      ]
    })

    expect(stored).toEqual(['#good'])
  })
})
