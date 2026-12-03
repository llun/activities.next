import { isValidAtUri } from '@atproto/syntax'

import { extractPdsRecordBacklinks } from '@/lib/services/pds/prepare'

describe('extractPdsRecordBacklinks', () => {
  it('enforces the 2048-character linkTo cap on valid AT-URI subjects', () => {
    const prefix = 'at://did:plc:author1/app.bsky.feed.post/'
    const atLimit = prefix + 'a'.repeat(2048 - prefix.length)
    const overLimit = prefix + 'a'.repeat(2049 - prefix.length)

    expect(atLimit.length).toBe(2048)
    expect(overLimit.length).toBe(2049)
    expect(isValidAtUri(atLimit)).toBe(true)
    expect(isValidAtUri(overLimit)).toBe(true)

    expect(
      extractPdsRecordBacklinks({
        $type: 'app.bsky.feed.like',
        subject: { uri: atLimit, cid: 'bafyreidummycid' }
      })
    ).toEqual([{ path: 'subject.uri', linkTo: atLimit }])

    expect(
      extractPdsRecordBacklinks({
        $type: 'app.bsky.feed.like',
        subject: { uri: overLimit, cid: 'bafyreidummycid' }
      })
    ).toEqual([])
  })

  it('ignores follow subjects that are not valid DIDs', () => {
    expect(
      extractPdsRecordBacklinks({
        $type: 'app.bsky.graph.follow',
        subject: 'not-a-valid-did'
      })
    ).toEqual([])

    expect(
      extractPdsRecordBacklinks({
        $type: 'app.bsky.graph.follow',
        subject: 'did:plc:target1'
      })
    ).toEqual([{ path: 'subject', linkTo: 'did:plc:target1' }])
  })
})
