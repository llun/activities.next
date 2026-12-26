import {
  getHashtagPageName,
  getHashtagUrl,
  isHashtagName,
  isMastodonHashtagName,
  matchesHashtagName,
  normalizeHashtagParam,
  normalizeHashtagSearchName,
  readHashtagName
} from './mastodonHashtag'

describe('matchesHashtagName', () => {
  it("agrees with Mastodon's regex on worst-case shaped names", () => {
    // The reference is the regex the scan replaces, which is only affordable on
    // names this short.
    const W = '\\p{Alphabetic}\\p{M}\\p{Nd}\\p{Pc}'
    const S = '_\\u00B7\\u30FB\\u200C'
    const reference = new RegExp(
      `^(?:[${W}][${W}${S}]*[\\p{Alphabetic}${S}][${W}${S}]*[${W}]|[${W}]*[\\p{Alphabetic}][${W}]*)$`,
      'u'
    )
    const names: string[] = []
    const patterns = ['1·_··_··_', '1_', '_·', '1·', 'a_', '_1·_']
    for (const pattern of patterns) {
      for (let offset = 0; offset < 9; offset++) {
        const body = pattern.repeat(Math.ceil(60 / pattern.length) + 1)
        for (const tail of ['', '·', '\u200C', '_·\u200C', 'a']) {
          names.push(body.slice(offset, offset + 60 - tail.length) + tail)
        }
      }
    }
    for (let n = 1; n <= 30; n++) names.push('1_'.repeat(n) + '\u200C')
    expect(names.length).toBeGreaterThan(100)
    for (const name of names) {
      expect(matchesHashtagName(name)).toBe(reference.test(name))
    }
  })

  it('scans worst-case names of 100k+ characters in linear time', () => {
    // Digits and separators only, so no character has a letter to stop a
    // backtracking regex early. The quadratic regex needs about 8 seconds at
    // 100k characters; the scan needs a few milliseconds. The budget is far
    // above that so a slow or busy machine does not fail the test.
    const size = 100_000
    const half = size / 2
    const names = [
      `1${'_·'.repeat(half)}·`,
      `${'1_'.repeat(half)}·`,
      `1${'_'.repeat(size)}·`,
      // Valid: starts and ends with a digit, with separators inside.
      `1${'_·'.repeat(half)}1`
    ]
    const expected = names.map((_, index) => index === names.length - 1)
    const started = performance.now()
    const results = names.map((name) => matchesHashtagName(name))
    expect(performance.now() - started).toBeLessThan(2000)
    expect(results).toEqual(expected)
  })
})

describe('normalizeHashtagSearchName', () => {
  it.each([
    ['#Running', 'running'],
    [' ##Trail_Running_2024 ', 'trail_running_2024'],
    ['Eisvögel', 'eisvögel'],
    ['Eisvo\u0308gel', 'eisvögel'],
    ['CAFE\u0301', 'café'],
    ['นก', 'นก'],
    // Every way to write SARA AM is the letter itself, not its two halves.
    ['ค่ำ', 'ค่ำ'],
    ['น้ำตก', 'น้ำตก'],
    ['日本語', '日本語'],
    ['ＣＡＦＥ', 'cafe'],
    ['ｶﾗｽ', 'カラス'],
    // Marks other than the Thai ones are left out, as Mastodon does.
    ['हिन्दी', 'हिनदी'],
    // Nothing valid in the name: an old row keeps the key it has.
    ['🎉', '🎉'],
    ['foo-bar', 'foo-bar'],
    ['#', '']
  ])('folds %j to %j', (name, key) => {
    expect(normalizeHashtagSearchName(name)).toBe(key)
  })

  it('gives the same key again for every character and for mixed names', () => {
    const unstable: string[] = []
    const check = (name: string) => {
      const key = normalizeHashtagSearchName(name)
      if (normalizeHashtagSearchName(key) !== key) {
        unstable.push(
          [...name].map((c) => c.codePointAt(0)!.toString(16)).join()
        )
      }
    }
    const letters: string[] = []
    for (let code = 1; code < 0x30000; code++) {
      if (code >= 0xd800 && code <= 0xdfff) continue
      const char = String.fromCodePoint(code)
      check(`a${char}b`)
      if (/[\p{L}\p{M}\p{N}\p{P}\p{S}]/u.test(char)) letters.push(char)
    }
    // A fixed linear congruential generator, so a failure reproduces.
    let seed = 12345
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648)
    for (let run = 0; run < 50_000; run++) {
      let name = ''
      for (let index = 0; index < 4; index++) {
        name += letters[next() % letters.length]
      }
      check(name)
      check(name.normalize('NFD'))
    }
    expect(unstable).toEqual([])
  })

  it('leaves the key of every ASCII name what it always was', () => {
    for (let code = 0x21; code < 0x7f; code++) {
      const name = `A${String.fromCharCode(code)}z`
      expect(normalizeHashtagSearchName(name)).toBe(name.toLowerCase())
    }
  })
})

describe('isHashtagName', () => {
  it.each([
    ['Eisvögel', true],
    ['Eisvo\u0308gel', true],
    ['ค่ำ', true],
    ['हिन्दी', true],
    ['می\u200Cخواهم', true],
    ['コード・ラボ', true],
    ['___', true],
    ['1_1', true],
    ['2024election', true],
    ['1', false],
    ['123', false],
    ['_', false],
    ['__', false],
    ['foo·', false],
    ['foo-bar', false],
    ['🎉', false],
    ['', false],
    // `ŀ` folds to `l·`, which ends in a separator.
    ['abcŀ', false],
    ['a'.repeat(254), true],
    // `#` and 255 characters do not fit the name column.
    ['a'.repeat(255), false],
    // A half-width voicing mark alone: nothing is left of it once folded.
    ['\uff9e', false],
    // One character that composes to two.
    ['\u0958'.repeat(127), true],
    ['\u0958'.repeat(128), false],
    // One character that folds to 18.
    ['ﷺ'.repeat(20), false]
  ])('%j: %s', (name, expected) => {
    expect(isHashtagName(name)).toBe(expected)
  })
})

describe('readHashtagName', () => {
  it.each([
    ['#Eisvögel, und', 'Eisvögel'],
    ['#ค่ำ คืน', 'ค่ำ'],
    ['#日本語。次', '日本語'],
    ['#日本語、次', '日本語'],
    ['#fun🎉', 'fun'],
    ['#foo-bar', 'foo'],
    ['#foo· bar', 'foo'],
    ['#コード・ラボ・', 'コード・ラボ'],
    ['#a#b', 'a'],
    ['#1', null],
    ['#️⃣ keycap', null],
    ['# heading', null],
    ['##two', null],
    ['no', null]
  ])('%j: %j', (text, expected) => {
    expect(readHashtagName(text)).toBe(expected)
  })
})

describe('getHashtagUrl', () => {
  it('is a percent-encoded address of the key', () => {
    const url = getHashtagUrl('https://a.test', '#Eisvo\u0308gel')
    expect(url).toBe('https://a.test/tags/eisv%C3%B6gel')
    expect(new URL(url).href).toBe(url)
  })
})

describe('getHashtagPageName', () => {
  it.each([
    ['running', 'running'],
    ['Eisv%C3%B6gel', 'Eisvögel'],
    ['Eisvo%CC%88gel', 'Eisvögel'],
    ['%E0%B8%84%E0%B9%88%E0%B8%B3', 'ค่ำ'],
    ['日本語', '日本語'],
    // Decoded once: the inner escape is not a letter.
    ['Eisv%25C3%25B6gel', null],
    ['2024', null],
    ['a%2Fb', null],
    ['%zz', null],
    ['_', null]
  ])('%s: %s', (param, expected) => {
    expect(getHashtagPageName(param)).toBe(expected)
  })
})

describe('isMastodonHashtagName', () => {
  it.each([
    { description: 'an ascii word tag', name: 'running', expected: true },
    { description: 'an underscore tag', name: 'trail_running', expected: true },
    { description: 'japanese letters', name: '日本語', expected: true },
    { description: 'thai letters', name: 'ไทย', expected: true },
    { description: 'accented letters', name: 'café', expected: true },
    {
      description: 'a decomposed accent',
      name: 'cafe\u0301',
      expected: true
    },
    { description: 'a thai tone mark', name: 'ค่ำ', expected: true },
    {
      description: 'an inner middle dot',
      name: 'コード・ラボ',
      expected: true
    },
    { description: 'digits only', name: '2024', expected: true },
    { description: 'an empty string', name: '', expected: false },
    { description: 'a space', name: 'two words', expected: false },
    { description: 'a dash', name: 'foo-bar', expected: false },
    { description: 'a leading hash', name: '#running', expected: false },
    { description: 'an emoji', name: 'fun🎉', expected: false }
  ])('returns $expected for $description', ({ name, expected }) => {
    expect(isMastodonHashtagName(name)).toBe(expected)
  })
})

describe('normalizeHashtagParam', () => {
  it.each([
    {
      description: 'a plain ascii name',
      param: 'running',
      expected: 'running'
    },
    {
      description: 'a decoded unicode name',
      param: '日本語',
      expected: '日本語'
    },
    {
      description: 'a percent-encoded unicode name',
      param: '%E6%97%A5%E6%9C%AC%E8%AA%9E',
      expected: '日本語'
    },
    {
      description: 'an encoded leading hash',
      param: '%23running',
      expected: 'running'
    },
    {
      description: 'a decomposed name, composed',
      param: 'cafe%CC%81',
      expected: 'caf\u00e9'
    },
    { description: 'invalid characters', param: 'foo-bar', expected: null },
    {
      description: 'an undecodable percent sequence',
      param: '100%zz',
      expected: null
    },
    { description: 'an empty string', param: '', expected: null },
    {
      description: 'a decoded name at the 255 limit',
      param: 'a'.repeat(255),
      expected: 'a'.repeat(255)
    },
    {
      description: 'a decoded name over the 255 limit',
      param: 'a'.repeat(256),
      expected: null
    },
    {
      description: 'a short unicode name whose encoded length exceeds 255',
      param: encodeURIComponent('あ'.repeat(30)),
      expected: 'あ'.repeat(30)
    }
  ])('returns $expected for $description', ({ param, expected }) => {
    expect(normalizeHashtagParam(param)).toBe(expected)
  })
})
