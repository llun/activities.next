// A fitness file's `mapError` when its post's route map changed and the Update
// that tells other servers could not be queued. The post itself keeps
// `routeMapUpdateOwed` until one is.
export const ROUTE_MAP_UPDATE_ERROR =
  'Other servers may still show the previous route map'
