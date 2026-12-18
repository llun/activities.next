import {
  ISO_639_1_CODES,
  formatLanguageOptionLabel,
  getLanguageName,
  getLanguageOption,
  getLanguageOptions,
  matchesLanguageQuery
} from './languageOptions'

describe('languageOptions', () => {
  it('lists every ISO 639-1 code once, sorted by English name', () => {
    const options = getLanguageOptions()
    expect(options).toHaveLength(ISO_639_1_CODES.length)
    expect(new Set(options.map((option) => option.value)).size).toBe(183)
    const labels = options.map((option) => option.label)
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b, 'en')))
  })

  it('names languages in English and in their own language', () => {
    expect(getLanguageOption('de')).toEqual({
      value: 'de',
      label: 'German',
      nativeLabel: 'Deutsch'
    })
    expect(getLanguageOption('en')).toEqual({ value: 'en', label: 'English' })
    expect(formatLanguageOptionLabel(getLanguageOption('th'))).toBe(
      'Thai — ไทย'
    )
  })

  it('names a stored code with a region or an underscore, and falls back to the code', () => {
    expect(getLanguageName('zh_TW')).toMatch(/Chinese/)
    expect(getLanguageName('qqq')).toBe('qqq')
    expect(getLanguageName('not a code')).toBe('not a code')
  })

  it('puts a code the list lacks first, and never twice', () => {
    expect(getLanguageOptions('fil')[0]?.value).toBe('fil')
    expect(getLanguageOptions('fil')).toHaveLength(184)
    expect(getLanguageOptions('en')).toHaveLength(183)
  })

  it('matches a query against the code, the English name and the own name, ignoring case and accents', () => {
    const french = getLanguageOption('fr')
    expect(matchesLanguageQuery(french, 'FR')).toBe(true)
    expect(matchesLanguageQuery(french, 'fren')).toBe(true)
    expect(matchesLanguageQuery(french, 'francais')).toBe(true)
    expect(matchesLanguageQuery(french, 'german')).toBe(false)
    expect(matchesLanguageQuery(french, '  ')).toBe(true)
  })
})
