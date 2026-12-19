import {
  REPORT_CATEGORY_LABELS,
  getReportSummary
} from './reportCategoryLabels'

describe('getReportSummary', () => {
  it('joins the category, the attached posts and the server it came from', () => {
    expect(
      getReportSummary({
        category: 'spam',
        statusCount: 2,
        forwardedFrom: 'junk.example'
      })
    ).toBe('Spam · 2 posts attached · forwarded from junk.example')
  })

  it('leaves out what a report does not have', () => {
    expect(getReportSummary({ category: 'violation', statusCount: 0 })).toBe(
      'Rule violation'
    )
    expect(
      getReportSummary({
        category: 'other',
        statusCount: 1,
        forwardedFrom: null
      })
    ).toBe('Other · 1 post attached')
  })

  it('labels every category', () => {
    expect(Object.keys(REPORT_CATEGORY_LABELS).sort()).toEqual([
      'legal',
      'other',
      'spam',
      'violation'
    ])
  })
})
