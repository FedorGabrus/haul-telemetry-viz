import { lazy } from 'react'
import type { MapLibraryDef } from './types'

/**
 * The map-library comparison registry — the twin of `src/charts/registry.ts`.
 *
 * Every panel is lazy-loaded. Loaded eagerly, deck.gl + OpenLayers + Leaflet +
 * MapLibre would be several megabytes on the chart route, which pays for
 * nothing there. The chart page already splits Plotly out for the same reason.
 *
 * `notes` is a verdict, and the verdicts here are meant to be rewritten from
 * what the scorecard actually measures rather than from what the docs claim.
 */

const DeckGlPanel = lazy(() => import('./deckgl/DeckGlPanel').then((m) => ({ default: m.DeckGlPanel })))
const MaplibrePanel = lazy(() => import('./maplibre/MaplibrePanel').then((m) => ({ default: m.MaplibrePanel })))
const LeafletPanel = lazy(() => import('./leaflet/LeafletPanel').then((m) => ({ default: m.LeafletPanel })))
const OpenLayersPanel = lazy(() =>
  import('./openlayers/OpenLayersPanel').then((m) => ({ default: m.OpenLayersPanel })),
)
const EChartsGeoPanel = lazy(() => import('./echarts/EChartsGeoPanel').then((m) => ({ default: m.EChartsGeoPanel })))

export const MAP_LIBRARIES: MapLibraryDef[] = [
  {
    id: 'deckgl',
    name: 'deck.gl + MapLibre',
    version: '9.3.10',
    Component: DeckGlPanel,
    capabilities: {
      renderer: 'webgl',
      colorGranularity: 'per-vertex',
      animation: 'built-in',
      basemap: 'vector+raster',
      aggregation: true,
      needsDecimation: false,
    },
    adapterLoc: 354,
    notes:
      'The only one that takes the worker\'s typed arrays as-is: PathLayer in binary mode draws the whole two-day track in one call, per-vertex colour included, and _pathType open breaks the line at every dropout for free. TripsLayer gives the playhead. Costs a precision audit — positions must stay Float64 and timestamps must be rebased to seconds, both of which fail silently.',
  },
  {
    id: 'maplibre',
    name: 'MapLibre GL',
    version: '6.4.0',
    Component: MaplibrePanel,
    capabilities: {
      renderer: 'webgl',
      colorGranularity: 'ramp-256',
      animation: 'manual',
      basemap: 'vector+raster',
      aggregation: false,
      needsDecimation: false,
    },
    adapterLoc: 392,
    notes:
      'line-gradient is the obvious answer and it is a dead end: an interpolate gradient bakes to a 256-texel ramp however many stops you give it, and line-progress restarts at 0 for every gap segment, so segments cannot share an expression. step widens the texture; chunked data-driven line-color is what actually scales. Version 6 also externalised its worker to a sibling dist file resolved from import.meta.url, which any bundler turns into a silent 404 — see src/maps/maplibreWorker.ts.',
  },
  {
    id: 'leaflet',
    name: 'Leaflet (canvas)',
    version: '1.9.4',
    Component: LeafletPanel,
    capabilities: {
      renderer: 'canvas',
      colorGranularity: 'bucketed',
      animation: 'manual',
      basemap: 'raster',
      aggregation: false,
      needsDecimation: true,
    },
    adapterLoc: 300,
    notes:
      'The no-WebGL baseline, and the only panel handed pre-decimated data. Like OpenLayers it measures zoom against 256px tiles, one level off the shared camera. Bucketing into 12 multi-polylines is genuinely the right shape — one stroke per layer — but the cost is upstream: _projectLatlngs allocates a Point per vertex on every zoom, before clipping and simplification, so smoothFactor cannot help. Raster tiles only. Its playhead resolves against that decimated buffer, so the marker sits on a coarser fix than the other four — expected, not drift.',
  },
  {
    id: 'openlayers',
    name: 'OpenLayers (WebGL)',
    version: '10.10.0',
    Component: OpenLayersPanel,
    capabilities: {
      renderer: 'webgl',
      colorGranularity: 'per-vertex',
      animation: 'manual',
      basemap: 'raster',
      aggregation: false,
      needsDecimation: false,
    },
    adapterLoc: 303,
    notes:
      'The surprise, and confirmed painting rather than merely constructed. WebGLVector does render LineStrings, and line-metric reads the M ordinate per vertex — so an XYM geometry gives a true per-vertex gradient from one feature per segment, which is strictly more than MapLibre can express. Its View measures zoom against 256px tiles, one level off the shared camera. Renderer is flagged experimental, setStyle rebuilds the whole batch, and the layer leaks its GL context unless disposed by hand.',
  },
  {
    id: 'echarts',
    name: 'ECharts (no basemap)',
    version: '6.1.0',
    Component: EChartsGeoPanel,
    capabilities: {
      renderer: 'canvas',
      colorGranularity: 'bucketed',
      animation: 'built-in',
      basemap: 'none',
      aggregation: false,
      needsDecimation: true,
    },
    adapterLoc: 304,
    notes:
      'Already in the bundle, and answers only "can one library do charts and maps". No basemap: a cartesian grid in Mercator metres draws the geometry correctly and tells you nothing about where the road is. series.effect does give an animated trail natively, which every other panel hand-rolls.',
  },
]

export function mapLibraryById(id: string): MapLibraryDef {
  return MAP_LIBRARIES.find((l) => l.id === id) ?? MAP_LIBRARIES[0]
}
