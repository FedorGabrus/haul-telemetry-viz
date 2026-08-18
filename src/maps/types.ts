import type { ComponentType } from 'react'
import type { LoadedTrack, TrackVariant } from '../data/useTrackData'
import type { TimeRange } from '../data/types'
import type { BasemapDef } from './basemaps'
import type { ColorBy } from './palette'

/** How the plain-MapLibre panel colours its line. Three modes because the
 *  interesting result there is a ceiling, and one control cannot show a ceiling
 *  honestly — see `gradientExpression` in `binary.ts`. */
export type GradientMode = 'interpolate' | 'step' | 'chunked'

/**
 * The contract every map library is wrapped in.
 *
 * **High-frequency state does not arrive as props.** The camera and the
 * playhead both change at frame rate, so adapters subscribe to `viewStore` and
 * `playheadStore` directly and push into their map's own imperative API. Props
 * carry only what changes at human speed.
 *
 * **The camera is externally owned.** Every adapter reads `viewStore` on mount
 * and publishes user-driven moves back to it. Applying a foreign view makes the
 * map fire its own move event, so adapters must guard against re-publishing
 * their own echo — the same failure the chart page hit with uPlot's `setScale`,
 * where a hook that could not distinguish "the user did this" from "you just
 * did this" turned one gesture into an unbounded feedback loop.
 */
export interface MapAdapterProps {
  panelId: string
  /** Null only before the worker's first (and only) message lands. */
  variant: TrackVariant | null
  /** The whole loaded dataset, for panels that need a different variant —
   *  Leaflet takes the pre-reduced one regardless of the LOD control. */
  track: LoadedTrack | null
  bounds: TimeRange
  basemap: BasemapDef
  colorBy: ColorBy
  /** Trail length behind the playhead, in seconds of session time. */
  trailSeconds: number
  /** deck.gl only: render into MapLibre's own GL context. */
  interleaved: boolean
  /** deck.gl only: overlay dwell-time aggregation instead of the path. */
  aggregation: 'none' | 'heatmap' | 'hexagon'
  /** MapLibre only. */
  gradientMode: GradientMode
  gradientStops: number
  chunkSize: number
  width: number
  height: number
}

export type RendererKind = 'webgl' | 'canvas'
/** How per-vertex colour is achieved, which is the sharpest axis of difference
 *  between these libraries. */
export type ColorGranularity = 'per-vertex' | 'per-chunk' | 'bucketed' | 'ramp-256'
export type AnimationKind = 'built-in' | 'manual'
export type BasemapSupport = 'vector+raster' | 'raster' | 'none'

export interface MapCapabilities {
  renderer: RendererKind
  colorGranularity: ColorGranularity
  animation: AnimationKind
  basemap: BasemapSupport
  aggregation: boolean
  /** Can it be handed the full-rate buffer, or does it need its own reduction
   *  stage before it will stay interactive? */
  needsDecimation: boolean
}

export interface MapLibraryDef {
  id: string
  name: string
  version: string
  Component: ComponentType<MapAdapterProps>
  capabilities: MapCapabilities
  /**
   * Lines in the adapter file. A rough proxy for "how painful", and rough in
   * three specific ways worth knowing before leaning on it:
   *
   *  - **It counts comments**, which are 18-23% of every one of these files.
   *    MapLibre tops the column partly because its `line-gradient` dead end and
   *    the worker bug needed forty lines to write down.
   *  - **It is hand-maintained**, so it drifts silently every time an adapter is
   *    edited. All five were stale by 50-100 lines before the playhead work.
   *  - **It excludes shared code**, where the per-library work actually hides:
   *    about 170 of `binary.ts`'s 259 lines serve deck.gl (`packTrack`,
   *    `packColors`) and MapLibre (`toChunkedGeoJson`, `toSegmentLines`,
   *    `gradientExpression`) alone. Attributed honestly, those two would lead by
   *    more than this column shows.
   *
   * On code lines only it reads 256 / 242 / 204 / 193 / 193 rather than
   * 392 / 354 / 304 / 303 / 300 — same top two, but OpenLayers moves from third
   * to joint-last.
   */
  adapterLoc: number
  /** One-line verdict shown under the panel title. */
  notes: string
}
