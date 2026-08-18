/**
 * Web Mercator helpers, in **MapLibre's zoom convention**.
 *
 * The convention is the whole reason this file exists, and it is not universal.
 * A zoom number means nothing on its own: it is a scale only once you say which
 * tile size it is measured against. Measured at zoom 15, latitude -34.76:
 *
 * | Library          | how it was measured                          | world size | ground m/px |
 * |------------------|----------------------------------------------|------------|-------------|
 * | MapLibre 6.4     | `getBounds()` lon span = `360/32768` exactly  | `512 · 2^z`| **1.962**   |
 * | deck.gl 9.3      | shares MapLibre's transform                  | `512 · 2^z`| **1.962**   |
 * | OpenLayers 10.10 | `new View({zoom:15}).getResolution()` 4.7773 | `256 · 2^z`| **3.925**   |
 * | Leaflet 1.9      | `L.CRS.EPSG3857.scale(15)` = 8 388 608       | `256 · 2^z`| **3.925**   |
 *
 * Exactly a factor of two — **one whole zoom level**. This module, `fitBbox` and
 * the ECharts panel's own projection all speak the 512 convention; Leaflet and
 * OpenLayers speak the 256 one and must convert on the boundary (see
 * `toTile256Zoom` below). Before they did, those two panels were quietly showing
 * *four times the ground area* of everything else at the same shared camera,
 * which makes both the visual A/B and the frame-time comparison meaningless.
 *
 * None of this raises. The failure mode is a map that looks perfectly fine on
 * its own and is simply at the wrong scale — which is exactly how it survived:
 * the fit was written wrong independently in two places here (the initial camera
 * fit and the ECharts projection), and the Leaflet/OpenLayers offset hid behind
 * a separate `zoomSnap` bug that made Leaflet look wrong for a different reason.
 */

export const EARTH_RADIUS_M = 6378137
const TILE_SIZE = 512
const EQUATOR_M = 2 * Math.PI * EARTH_RADIUS_M

/** Ground metres per CSS pixel at a given zoom and latitude. */
export function metresPerPixel(zoom: number, latitude: number): number {
  return (EQUATOR_M * Math.cos((latitude * Math.PI) / 180)) / (TILE_SIZE * 2 ** zoom)
}

/**
 * Metres per CSS pixel **in the frame `projectMetres` returns**, which is
 * equator-scaled and therefore has no latitude term at all.
 *
 * The pair above and below is a trap, and the ECharts panel fell in it: mixing
 * a *ground* metres-per-pixel with *Mercator* metre coordinates scales the whole
 * panel by `cos(latitude)` — 22% at this site — and the result is a map that
 * looks entirely normal on its own and is simply at the wrong scale. Exactly the
 * failure mode as the 256/512 tile convention above, and just as silent; it only
 * survived because 1.22x reads as plausible where 4x does not.
 */
export function mercatorMetresPerPixel(zoom: number): number {
  return EQUATOR_M / (TILE_SIZE * 2 ** zoom)
}

/** Web Mercator metres from lon/lat. */
export function projectMetres(lon: number, lat: number): [number, number] {
  return [
    (lon * Math.PI * EARTH_RADIUS_M) / 180,
    EARTH_RADIUS_M * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)),
  ]
}

/** Inverse of `projectMetres`. */
export function unprojectMetres(x: number, y: number): [number, number] {
  return [
    (x * 180) / (Math.PI * EARTH_RADIUS_M),
    (Math.atan(Math.exp(y / EARTH_RADIUS_M)) * 360) / Math.PI - 90,
  ]
}

/**
 * Zoom-level offset between the 512 px convention this module uses and the
 * 256 px one Leaflet and OpenLayers use. Measured, not inferred — see the table
 * above. Adapters on the 256 side convert on both edges, or the shared camera
 * silently means two different scales.
 */
export const ZOOM_256_OFFSET = 1

/** Shared-camera zoom → the zoom Leaflet/OpenLayers need to show the same scale. */
export function toTile256Zoom(zoom: number): number {
  return zoom + ZOOM_256_OFFSET
}

/** Leaflet/OpenLayers zoom → the shared camera's zoom. Inverse of the above. */
export function fromTile256Zoom(zoom: number): number {
  return zoom - ZOOM_256_OFFSET
}

export interface Bbox {
  minLon: number
  minLat: number
  maxLon: number
  maxLat: number
}

export interface FitResult {
  longitude: number
  latitude: number
  zoom: number
}

/**
 * The zoom and centre that put `bbox` inside a `width` × `height` panel.
 *
 * Worked in projected metres rather than degrees, which sidesteps the other
 * easy mistake here: a latitude *span* in degrees is not linear in pixels under
 * Mercator, so fitting by degrees is wrong by a factor of `1 / cos(lat)`.
 */
export function fitBbox(bbox: Bbox, width: number, height: number, padding = 1.15): FitResult {
  const longitude = (bbox.minLon + bbox.maxLon) / 2
  const latitude = (bbox.minLat + bbox.maxLat) / 2

  const [x0, y0] = projectMetres(bbox.minLon, bbox.minLat)
  const [x1, y1] = projectMetres(bbox.maxLon, bbox.maxLat)

  // Mercator metres at the equator; scale to the centre latitude, which is the
  // frame metresPerPixel is expressed in.
  const cos = Math.cos((latitude * Math.PI) / 180)
  const spanX = Math.max(1, Math.abs(x1 - x0) * cos) * padding
  const spanY = Math.max(1, Math.abs(y1 - y0) * cos) * padding

  const zoomX = Math.log2((EQUATOR_M * cos * width) / (TILE_SIZE * spanX))
  const zoomY = Math.log2((EQUATOR_M * cos * height) / (TILE_SIZE * spanY))

  return { longitude, latitude, zoom: Math.min(zoomX, zoomY) }
}
