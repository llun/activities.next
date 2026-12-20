import {
  TILE_EXTENT,
  TILE_LADDER_ZOOMS,
  TILE_MAX_ZOOM,
  TILE_MIN_ZOOM
} from './constants'
import {
  buildHeatmapTileSource,
  buildSharedHeatmapTileSource,
  isFullMapHeatmap
} from './tileSource'

describe('isFullMapHeatmap', () => {
  it.each([
    {
      description: 'all time, every sport',
      heatmap: { periodType: 'all_time' },
      expected: true
    },
    {
      description: 'all time, one sport',
      heatmap: { periodType: 'all_time', activityType: 'running' },
      expected: false
    },
    {
      description: 'one year, every sport',
      heatmap: { periodType: 'yearly' },
      expected: false
    },
    {
      description: 'one month, every sport',
      heatmap: { periodType: 'monthly' },
      expected: false
    },
    {
      description: 'an explicitly null sport',
      heatmap: { periodType: 'all_time', activityType: null },
      expected: true
    },
    {
      description: 'a blank sport, which the job would read as a filter',
      heatmap: { periodType: 'all_time', activityType: '' },
      expected: false
    }
  ])('answers $expected for $description', ({ heatmap, expected }) => {
    expect(isFullMapHeatmap(heatmap)).toBe(expected)
  })
})

const ladder = {
  minZoom: TILE_MIN_ZOOM,
  maxZoom: TILE_MAX_ZOOM,
  ladder: [...TILE_LADDER_ZOOMS],
  extent: TILE_EXTENT
}

const fullMap = { periodType: 'all_time', periodKey: 'all' }
const running = {
  periodType: 'all_time',
  periodKey: 'all',
  activityType: 'Running'
}
const year2024 = { periodType: 'yearly', periodKey: '2024' }
const completed = (variantKey: string, version = 3) => ({
  status: 'completed',
  version,
  variantKey
})

describe('buildHeatmapTileSource (owner)', () => {
  it.each([
    { description: 'the full map', heatmap: fullMap, variant: '' },
    {
      description: 'a sport',
      heatmap: running,
      variant: 'all_time:all:Running'
    },
    { description: 'a year', heatmap: year2024, variant: 'yearly:2024:' },
    {
      description: 'a sport in a year',
      heatmap: { ...year2024, activityType: 'Running' },
      variant: 'yearly:2024:Running'
    }
  ])(
    'describes the ladder of a completed pyramid for $description',
    ({ heatmap, variant }) => {
      expect(buildHeatmapTileSource(heatmap, completed(variant))).toEqual({
        version: 3,
        ...ladder,
        variant
      })
    }
  )

  it('hands out a copy of the ladder, not the shared constant', () => {
    const source = buildHeatmapTileSource(fullMap, completed(''))
    expect(source?.ladder).not.toBe(TILE_LADDER_ZOOMS)
  })

  it.each([
    {
      description: "another variant's pyramid",
      heatmap: running,
      pyramid: completed('')
    },
    {
      description: "a sport's pyramid under the full map",
      heatmap: fullMap,
      pyramid: completed('all_time:all:Running')
    },
    {
      description: 'a month, which never has a pyramid',
      heatmap: { periodType: 'monthly', periodKey: '2024-05' },
      pyramid: completed('monthly:2024-05:')
    },
    {
      description: 'a heatmap filtered to a blank sport',
      heatmap: { ...fullMap, activityType: '' },
      pyramid: completed('')
    },
    {
      description: 'an unknown period type',
      heatmap: { periodType: 'weekly', periodKey: 'all' },
      pyramid: completed('')
    },
    { description: 'no pyramid', heatmap: fullMap, pyramid: null },
    {
      description: 'a build still running',
      heatmap: fullMap,
      pyramid: { status: 'generating', version: 3, variantKey: '' }
    },
    {
      description: 'a failed build',
      heatmap: fullMap,
      pyramid: { status: 'failed', version: 3, variantKey: '' }
    },
    {
      description: 'a row that never built',
      heatmap: fullMap,
      pyramid: completed('', 0)
    }
  ])('has no tile source for $description', ({ heatmap, pyramid }) => {
    expect(buildHeatmapTileSource(heatmap, pyramid)).toBeNull()
  })
})

// The public surfaces' gate. It must fail CLOSED: a sport or year pyramid is
// the owner's alone, whatever row asks and whatever pyramid it is handed.
describe('buildSharedHeatmapTileSource (public)', () => {
  it('describes the full map from the full-map pyramid', () => {
    expect(
      buildSharedHeatmapTileSource({ periodType: 'all_time' }, completed(''))
    ).toEqual({ version: 3, ...ladder, variant: '' })
  })

  it.each([
    {
      description: 'a row filtered to one sport, even with its own pyramid',
      heatmap: { periodType: 'all_time', activityType: 'Running' },
      pyramid: completed('all_time:all:Running')
    },
    {
      description: 'a row filtered to one year, even with its own pyramid',
      heatmap: { periodType: 'yearly' },
      pyramid: completed('yearly:2024:')
    },
    {
      description: 'a filtered row handed the full-map pyramid',
      heatmap: { periodType: 'yearly' },
      pyramid: completed('')
    },
    {
      description: 'the full-map row handed a variant pyramid',
      heatmap: { periodType: 'all_time' },
      pyramid: completed('all_time:all:Running')
    },
    {
      description: 'a blank sport',
      heatmap: { periodType: 'all_time', activityType: '' },
      pyramid: completed('')
    },
    {
      description: 'no pyramid',
      heatmap: { periodType: 'all_time' },
      pyramid: null
    }
  ])('has no tile source for $description', ({ heatmap, pyramid }) => {
    expect(buildSharedHeatmapTileSource(heatmap, pyramid)).toBeNull()
  })
})
