import { useEffect, useRef } from 'react'
import Feature from 'ol/Feature.js'
import Map from 'ol/Map.js'
import View from 'ol/View.js'
import Point from 'ol/geom/Point.js'
import LineString from 'ol/geom/LineString.js'
import TileLayer from 'ol/layer/Tile.js'
import VectorLayer from 'ol/layer/Vector.js'
import WebGLVectorLayer from 'ol/layer/WebGLVector.js'
import VectorSource from 'ol/source/Vector.js'
import XYZ from 'ol/source/XYZ.js'
import Style from 'ol/style/Style.js'
import Circle from 'ol/style/Circle.js'
import Fill from 'ol/style/Fill.js'
import Stroke from 'ol/style/Stroke.js'
import { fromLonLat, toLonLat } from 'ol/proj.js'
import 'ol/ol.css'

import { normalisedValue } from '../binary'
import { fromTile256Zoom, toTile256Zoom } from '../mercator'
import { toRasterTemplate } from '../basemaps'
import {
  MAP_CHROME,
  PLAYHEAD_CORE_PX,
  PLAYHEAD_CORE_STROKE_PX,
  PLAYHEAD_RING_PX,
  PLAYHEAD_RING_WIDTH_PX,
  RAMP,
  TRACK_WIDTH_PX,
  rampCss,
} from '../palette'
import { resolvePlayhead } from '../playhead'
import type { MapAdapterProps } from '../types'
import { playheadStore, publishView, viewIsForeign, viewStore } from '../../track/store'

/**
 * OpenLayers, WebGL vector layer.
 *
 * The surprise of this comparison. `ol/layer/WebGLVector` renders LineStrings
 * (the points-only class is `WebGLPoints` — that is the usual confusion), and
 * it has something no other library here offers: `['line-metric']` reads the
 * **M component of each vertex**, linearly interpolated along every segment.
 *
 * So packing speed into an `XYM` geometry gives a genuine per-vertex gradient
 * from one feature per gap-segment — no chunking, no 256-texel ceiling, no
 * per-part progress reset. That is strictly more capable than MapLibre's
 * `line-gradient` for exactly this use case.
 *
 * Two costs. The renderer self-describes as experimental, and `setStyle()`
 * rebuilds the whole GPU batch — so anything animated has to go through
 * `updateStyleVariables()` rather than a restyle. And the class carries a
 * bolded warning in its own source: a `WebGLVector` layer **must** be disposed
 * manually or its GL context is never collected.
 */

const M_STOPS = 8

function strokeColorExpression(): unknown[] {
  const expr: unknown[] = ['interpolate', ['linear'], ['line-metric']]
  for (let i = 0; i < M_STOPS; i++) {
    const u = i / (M_STOPS - 1)
    expr.push(u, rampCss(u))
  }
  return expr
}

/** Ring plus core, as two `Style`s on one feature — OpenLayers renders an array
 *  of styles in order, so this is the same two circles every other adapter
 *  draws, built once rather than per frame. */
function markerStyles(colour: string): Style[] {
  return [
    new Style({
      image: new Circle({
        radius: PLAYHEAD_RING_PX,
        stroke: new Stroke({ color: colour, width: PLAYHEAD_RING_WIDTH_PX }),
      }),
    }),
    new Style({
      image: new Circle({
        radius: PLAYHEAD_CORE_PX,
        fill: new Fill({ color: colour }),
        stroke: new Stroke({ color: MAP_CHROME.playheadHalo, width: PLAYHEAD_CORE_STROKE_PX }),
      }),
    }),
  ]
}

/**
 * Explicit stacking.
 *
 * OpenLayers draws unranked layers in insertion order, and the track layer is
 * rebuilt — removed and re-added — on every colour change, which puts it back
 * on top of a marker added before it. Ranking the three layers removes the
 * dependency on when each happened to be inserted.
 */
const LAYER_Z = { basemap: 0, track: 10, playhead: 20 } as const

const LIVE_STYLE = markerStyles(MAP_CHROME.playhead)
const GAP_STYLE = markerStyles(MAP_CHROME.playheadGap)

export function OpenLayersPanel({ panelId, variant, bounds, basemap, colorBy, width, height }: MapAdapterProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<Map | null>(null)
  const tileRef = useRef<TileLayer<XYZ> | null>(null)
  const trackLayerRef = useRef<WebGLVectorLayer | null>(null)
  const playheadRef = useRef<Feature<Point> | null>(null)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const v = viewStore.get()
    const view = new View({
      center: fromLonLat([v.longitude, v.latitude]),
      // OpenLayers measures zoom against 256 px tiles, the shared camera
      // against MapLibre's 512. One level apart — see src/maps/mercator.ts.
      zoom: toTile256Zoom(v.zoom),
      rotation: (-v.bearing * Math.PI) / 180,
      // Fractional zoom must survive: the shared camera arrives at 15.409 and
      // snapping it would both mis-scale this panel and push a rounded value
      // back out through publishView, dragging every other panel with it.
      constrainResolution: false,
    })

    const map = new Map({ target: host, layers: [], view, controls: [] })
    mapRef.current = map

    const onMove = () => {
      const c = toLonLat(view.getCenter() ?? [0, 0])
      publishView(panelId, {
        longitude: c[0],
        latitude: c[1],
        zoom: fromTile256Zoom(view.getZoom() ?? toTile256Zoom(v.zoom)),
        bearing: (-(view.getRotation() ?? 0) * 180) / Math.PI,
        pitch: viewStore.get().pitch,
      })
    }
    view.on('change', onMove)

    return () => {
      view.un('change', onMove)
      // Mandatory, and flagged in bold in OpenLayers' own source: without an
      // explicit dispose the underlying WebGL context is never collected. With
      // one panel mounting per library switch, a leak here goes unnoticed until
      // the browser silently evicts a live context and maps start going blank.
      trackLayerRef.current?.dispose()
      trackLayerRef.current = null
      map.setTarget(undefined)
      map.dispose()
      mapRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])


  // Sync the renderer to the container after layout.
  //
  // Every one of these libraries measures its container once, at construction,
  // and each panel is mounted inside a Suspense boundary from a lazy chunk — so
  // construction can land before the browser has laid the host div out. Cheap
  // insurance rather than a diagnosed bug: nothing here has been observed to
  // mis-size, but a stale size does not raise, it just paints wrong.
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const observer = new ResizeObserver(() => mapRef.current?.updateSize())
    observer.observe(host)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (tileRef.current) {
      map.removeLayer(tileRef.current)
      tileRef.current.dispose()
    }
    const raster = toRasterTemplate(basemap)
    const layer = new TileLayer({
      source: new XYZ({ url: raster.url, attributions: raster.attribution, maxZoom: raster.maxZoom }),
      zIndex: LAYER_Z.basemap,
    })
    tileRef.current = layer
    map.addLayer(layer)
  }, [basemap])

  useEffect(() => {
    return viewStore.subscribe(() => {
      const map = mapRef.current
      if (!map || !viewIsForeign(panelId)) return
      const v = viewStore.get()
      const view = map.getView()
      view.setCenter(fromLonLat([v.longitude, v.latitude]))
      view.setZoom(toTile256Zoom(v.zoom))
      view.setRotation((-v.bearing * Math.PI) / 180)
    })
  }, [panelId])

  // The track: one XYM LineString per gap-segment, M carrying the colour value.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !variant) return

    if (trackLayerRef.current) {
      map.removeLayer(trackLayerRef.current)
      trackLayerRef.current.dispose()
      trackLayerRef.current = null
    }

    const { track: t, segments } = variant
    const features = segments.map((seg) => {
      const coords: number[][] = []
      for (let i = seg.start; i < seg.end; i++) {
        const [x, y] = fromLonLat([t.lon[i], t.lat[i]])
        // Third ordinate is M, not Z — declared by the 'XYM' layout below.
        coords.push([x, y, normalisedValue(t, i, colorBy, bounds)])
      }
      return new Feature({ geometry: new LineString(coords, 'XYM') })
    })

    const layer = new WebGLVectorLayer({
      source: new VectorSource({ features }),
      zIndex: LAYER_Z.track,
      disableHitDetection: true,
      style: {
        'stroke-width': TRACK_WIDTH_PX,
        'stroke-color': strokeColorExpression(),
      },
    })
    trackLayerRef.current = layer
    map.addLayer(layer)

    return () => {
      map.removeLayer(layer)
      layer.dispose()
      if (trackLayerRef.current === layer) trackLayerRef.current = null
    }
  }, [variant, colorBy, bounds])

  // Playhead on a plain canvas vector layer — one point, no batch to rebuild.
  //
  // Created *and* positioned in one effect, from the live playhead. Splitting
  // those two across effects is what leaves every other panel on this page with
  // a marker parked at index 0.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !variant) return

    const start = resolvePlayhead(variant, playheadStore.get())
    if (!start) return

    const feature = new Feature({ geometry: new Point(fromLonLat([start.lon, start.lat])) })
    feature.set('gap', start.inGap)
    playheadRef.current = feature

    const layer = new VectorLayer({
      source: new VectorSource({ features: [feature] }),
      zIndex: LAYER_Z.playhead,
      // A style function rather than a fixed style: `set('gap', …)` then flips
      // the marker to its dropout colour with no restyle of the layer.
      style: (f) => (f.get('gap') ? GAP_STYLE : LIVE_STYLE),
    })
    map.addLayer(layer)

    const move = () => {
      const fix = resolvePlayhead(variant, playheadStore.get())
      if (!fix) return
      feature.getGeometry()?.setCoordinates(fromLonLat([fix.lon, fix.lat]))
      if (feature.get('gap') !== fix.inGap) feature.set('gap', fix.inGap)
    }
    const unsubscribe = playheadStore.subscribe(move)

    return () => {
      unsubscribe()
      map.removeLayer(layer)
      layer.dispose()
      playheadRef.current = null
    }
  }, [variant])

  return (
    <div style={{ width, height, position: 'relative' }}>
      <div ref={hostRef} style={{ width, height }} />
      <div
        style={{
          position: 'absolute',
          left: 8,
          bottom: 8,
          zIndex: 5,
          padding: '2px 6px',
          borderRadius: 4,
          background: 'rgba(252, 252, 251, 0.82)',
          fontSize: 11,
          color: MAP_CHROME.playhead,
          fontVariantNumeric: 'tabular-nums',
          pointerEvents: 'none',
        }}
      >
        {variant?.segments.length ?? 0} XYM features · per-vertex via line-metric ({RAMP.length}-stop ramp)
      </div>
    </div>
  )
}
