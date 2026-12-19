/**
 * One of a post's photos drawn on its activity map, by attachment. The server
 * decides which places the viewer may see (`loadRidePhotoPins`); the page only
 * draws them.
 */
export interface RidePhotoPin {
  attachmentId: string
  latitude: number
  longitude: number
}
