import { buildRideRouteMapAltText } from '@/lib/services/fitness-files/activityCaption'
import type { FitnessActivityData } from '@/lib/services/fitness-files/activityData'

import {
  ROUTE_MAP_ATTACHMENT_NAME,
  isGeneratedRouteMapName
} from './routeMapAttachmentName'

const ride = (overrides: Partial<FitnessActivityData>) =>
  ({
    activityType: 'ride',
    totalDistanceMeters: 62_400,
    elevationGainMeters: 540,
    ...overrides
  }) as FitnessActivityData

describe('isGeneratedRouteMapName', () => {
  it.each([
    ['a long ride with climbing', ride({})],
    ['a short ride', ride({ totalDistanceMeters: 8_250 })],
    ['a flat ride', ride({ elevationGainMeters: 0 })]
  ])('knows the alt text a ride map gets (%s)', (_, data) => {
    const altText = buildRideRouteMapAltText(data)
    expect(altText).not.toBeNull()
    expect(isGeneratedRouteMapName(altText ?? undefined)).toBe(true)
  })

  it('knows the default name', () => {
    expect(isGeneratedRouteMapName(ROUTE_MAP_ATTACHMENT_NAME)).toBe(true)
  })

  it.each([
    undefined,
    '',
    'Route map of a 62.4 km ride along the lake',
    'Activity route map around the lake',
    'A hilly loop along the river.'
  ])('leaves alt text an owner wrote alone (%j)', (name) => {
    expect(isGeneratedRouteMapName(name)).toBe(false)
  })
})
