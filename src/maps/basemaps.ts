/**
 * One basemap registry, consumed by all five adapters.
 *
 * Fairness is the whole point: if deck.gl gets satellite imagery and Leaflet
 * gets a grey raster, the "which reads better" judgement is about the tiles and
 * not about the library. Every panel draws the same track over the same tiles.
 *
 * All three are keyless. MapLibre wants a style document; Leaflet and
 * OpenLayers want an XYZ template — hence the two adapters at the bottom, so
 * the registry itself stays in one shape.
 */

import type { StyleSpecification } from 'maplibre-gl'

export type BasemapId = 'positron' | 'liberty' | 'satellite'

export interface BasemapDef {
  id: BasemapId
  name: string
  kind: 'vector' | 'raster'
  /** Vector styles only. */
  styleUrl?: string
  /** Raster only. `{z}/{y}/{x}` order varies — see the Esri note below. */
  tiles?: string[]
  maxZoom: number
  attribution: string
}

export const BASEMAPS: BasemapDef[] = [
  {
    id: 'positron',
    name: 'Positron',
    kind: 'vector',
    styleUrl: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
    maxZoom: 20,
    attribution: '© OpenStreetMap contributors © CARTO',
  },
  {
    id: 'liberty',
    name: 'Liberty',
    kind: 'vector',
    styleUrl: 'https://tiles.openfreemap.org/styles/liberty',
    maxZoom: 20,
    attribution: '© OpenMapTiles © OpenStreetMap contributors',
  },
  {
    id: 'satellite',
    name: 'Satellite',
    kind: 'raster',
    // Esri orders this {z}/{y}/{x} — y before x, unlike every other tile
    // server. Getting it wrong yields tiles from the wrong hemisphere rather
    // than an error, so it is worth stating out loud.
    tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
    maxZoom: 19,
    attribution: 'Esri, Maxar, Earthstar Geographics',
  },
]

/**
 * Liberty, not imagery.
 *
 * A vector street style is the honest default for this page: it is what a
 * production tracking view would ship, the viridis ramp reads against it, and
 * — unlike the raster entry — it exercises MapLibre's worker on load, which is
 * exactly the path that used to fail silently (see `maplibreWorker.ts`). A
 * raster default hid that bug for a whole build.
 *
 * The cost is visible and deliberate: Leaflet and OpenLayers cannot draw a
 * vector style at all, so they fall back to OSM raster below and the two halves
 * of the comparison no longer show identical tiles. That asymmetry is one of
 * the findings, so it is better on screen by default than tucked behind a
 * control nobody touches.
 */
export const DEFAULT_BASEMAP: BasemapId = 'liberty'

export function basemapById(id: BasemapId): BasemapDef {
  return BASEMAPS.find((b) => b.id === id) ?? BASEMAPS[0]
}

/**
 * What MapLibre needs: a style URL for the vector entries, or a synthesised
 * single-source raster style for the imagery one.
 */
export function toMaplibreStyle(basemap: BasemapDef): string | StyleSpecification {
  if (basemap.kind === 'vector' && basemap.styleUrl) return basemap.styleUrl
  return {
    version: 8,
    sources: {
      basemap: {
        type: 'raster',
        tiles: basemap.tiles ?? [],
        tileSize: 256,
        maxzoom: basemap.maxZoom,
        attribution: basemap.attribution,
      },
    },
    layers: [{ id: 'basemap', type: 'raster', source: 'basemap' }],
  }
}

/**
 * What Leaflet and OpenLayers need: an XYZ template.
 *
 * The vector entries have no raster equivalent, so they fall back to OSM's
 * standard tiles. That is a real asymmetry — a raster-only library cannot draw
 * a vector style — and it is one of the things the comparison is meant to
 * expose rather than hide, so the panel says so in its notes.
 */
export function toRasterTemplate(basemap: BasemapDef): { url: string; attribution: string; maxZoom: number } {
  if (basemap.kind === 'raster' && basemap.tiles) {
    return { url: basemap.tiles[0], attribution: basemap.attribution, maxZoom: basemap.maxZoom }
  }
  return {
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '© OpenStreetMap contributors',
    maxZoom: 19,
  }
}
