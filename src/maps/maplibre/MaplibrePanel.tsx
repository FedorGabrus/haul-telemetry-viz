import { useCallback, useEffect, useRef } from 'react'
// maplibre-gl 6 dropped the default export; everything is a named import now.
import { Map as MlMap, type CircleLayerSpecification, type GeoJSONSource, type LineLayerSpecification } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
// Side-effect import, and it must come before any MapLibre Map is constructed:
// without it MapLibre 6's worker 404s and every worker-parsed source — this
// panel's whole GeoJSON track included — silently never draws.
import '../maplibreWorker'

import { gradientExpression, toChunkedGeoJson, toSegmentLines } from '../binary'
import { MapHealthBanner } from '../MapHealthBanner'
import { useMapHealth } from '../mapHealth'
import { toMaplibreStyle } from '../basemaps'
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
import { resolvePlayhead, type PlayheadFix } from '../playhead'
import type { MapAdapterProps } from '../types'
import { playheadStore, publishView, viewIsForeign, viewStore } from '../../track/store'

/**
 * Plain MapLibre — no React wrapper, no deck.gl. The lightweight comparator.
 *
 * This panel exists to measure a ceiling, which is why it has three colour
 * modes rather than one.
 *
 * `line-gradient` is the obvious way to colour a track by speed, and it does
 * not scale. Verified in maplibre-gl 6.4.0 rather than inferred from docs:
 *
 *  - `src/webgl/draw/draw_line.ts:42-52` bakes the gradient into a texture of
 *    width **256**, and only widens it — `clamp(nextPowerOfTwo(...), 256,
 *    maxTextureSize)` — when the expression is a `step`. An `interpolate`
 *    gradient therefore cannot resolve more than 256 distinct colours no matter
 *    how many stops it is given, while still paying to evaluate all of them.
 *  - `src/util/color_ramp.ts:20-21` allocates one texture *row per line part*.
 *  - `@maplibre/geojson-vt/src/convert.ts:124` explodes a MultiLineString into
 *    separate features when `lineMetrics` is on, and `line_bucket.ts` resets
 *    distance per part — so `line-progress` restarts at 0 for **every**
 *    gap-split segment. Segments cannot share one expression: they all see the
 *    same 0→1 domain.
 *
 * Hence `chunked`: ordinary data-driven `line-color` over short constant-value
 * LineStrings, which needs no `lineMetrics`, has no resolution ceiling, and
 * trades feature count for correctness.
 */

const TRACK_SOURCE = 'track'
const PLAYHEAD_SOURCE = 'playhead'
/** Two layers on one source: the ring and the core. Listed so teardown removes
 *  both before the source they share, which MapLibre requires. */
const PLAYHEAD_LAYERS = ['playhead-ring', 'playhead-core'] as const

/**
 * The marker as GeoJSON.
 *
 * `gap` rides along as a feature property so the paint expressions can switch
 * colour from `setData` alone — repainting a layer would otherwise mean a
 * `setPaintProperty` call per tick, on the one panel whose whole point is to
 * measure what a style change costs.
 */
function playheadCollection(fix: PlayheadFix | null): GeoJSON.FeatureCollection {
  if (!fix) return { type: 'FeatureCollection', features: [] }
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [fix.lon, fix.lat] },
        properties: { gap: fix.inGap },
      },
    ],
  }
}

/** `#eb6834` normally, the muted colour while the receiver is in a dropout. */
const PLAYHEAD_COLOR_EXPR = ['case', ['get', 'gap'], MAP_CHROME.playheadGap, MAP_CHROME.playhead]

/**
 * Run `fn` once the style can accept layers, and return a canceller.
 *
 * Polls per animation frame rather than waiting on an event, because both
 * obvious events are races that fail the same silent way — a map that renders
 * its basemap perfectly and never receives the track:
 *
 *  - `map.once('idle')` fires when the map finishes pending work, so
 *    registering a moment after it has already settled waits for a next idle
 *    that never comes.
 *  - `map.on('styledata')` fires *while* a style loads, which can be entirely
 *    before `isStyleLoaded()` flips true, leaving no later event to re-check on.
 *
 * Polling costs a handful of frames once per style load and has no edge to miss.
 * If the style never settles this loop simply never fires — which used to be
 * silent, and is now reported by `useMapHealth` above.
 */
function whenStyleReady(map: MlMap, fn: () => void): () => void {
  if (map.isStyleLoaded()) {
    fn()
    return () => {}
  }
  let raf = 0
  let cancelled = false
  const tick = () => {
    if (cancelled) return
    if (map.isStyleLoaded()) {
      fn()
      return
    }
    raf = requestAnimationFrame(tick)
  }
  raf = requestAnimationFrame(tick)
  return () => {
    cancelled = true
    cancelAnimationFrame(raf)
  }
}

/** Data-driven line-colour over the chunk's mean value, for `chunked` mode. */
function colorRampExpression(): unknown[] {
  const expr: unknown[] = ['interpolate', ['linear'], ['get', 'v']]
  for (let i = 0; i < RAMP.length; i++) {
    expr.push(i / (RAMP.length - 1), rampCss(i / (RAMP.length - 1)))
  }
  return expr
}

export function MaplibrePanel({
  panelId,
  variant,
  bounds,
  basemap,
  colorBy,
  gradientMode,
  gradientStops,
  chunkSize,
  width,
  height,
}: MapAdapterProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<MlMap | null>(null)
  const statsRef = useRef<HTMLDivElement | null>(null)

  // The feature count below is drawn from what this panel *asked* MapLibre to
  // add, which is not the same claim as "it is on screen". See ../mapHealth.
  const health = useMapHealth(useCallback(() => mapRef.current, []))

  // Create the map once. Style changes go through setStyle, not a remount.
  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const v = viewStore.get()
    const map = new MlMap({
      container: host,
      style: toMaplibreStyle(basemap),
      center: [v.longitude, v.latitude],
      zoom: v.zoom,
      bearing: v.bearing,
      pitch: v.pitch,
      attributionControl: { compact: true },
    })
    mapRef.current = map

    const onMove = () => {
      const c = map.getCenter()
      publishView(panelId, {
        longitude: c.lng,
        latitude: c.lat,
        zoom: map.getZoom(),
        bearing: map.getBearing(),
        pitch: map.getPitch(),
      })
    }
    map.on('move', onMove)

    return () => {
      map.off('move', onMove)
      // Without this the GL context leaks. One-panel-at-a-time means a
      // mount/unmount on every library switch, and the browser evicts the
      // oldest live context silently rather than raising.
      map.remove()
      mapRef.current = null
    }
    // Only on mount: basemap and panelId changes are handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Basemap swaps re-apply the style, which drops the track layers — the build
  // effect below re-adds them because `basemap` is one of its dependencies.
  // Skipped on the first run: the map was constructed with this style already,
  // and setting it again restarts a style load for no reason.
  const appliedBasemapRef = useRef(basemap.id)
  useEffect(() => {
    const map = mapRef.current
    if (!map || appliedBasemapRef.current === basemap.id) return
    appliedBasemapRef.current = basemap.id
    map.setStyle(toMaplibreStyle(basemap))
  }, [basemap])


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
    const observer = new ResizeObserver(() => mapRef.current?.resize())
    observer.observe(host)
    return () => observer.disconnect()
  }, [])

  // Foreign camera moves.
  useEffect(() => {
    return viewStore.subscribe(() => {
      const map = mapRef.current
      if (!map || !viewIsForeign(panelId)) return
      const v = viewStore.get()
      map.jumpTo({ center: [v.longitude, v.latitude], zoom: v.zoom, bearing: v.bearing, pitch: v.pitch })
    })
  }, [panelId])

  // Build (or rebuild) the track layers.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !variant) return

    let cancelled = false

    const build = () => {
      if (cancelled || !map.isStyleLoaded()) return
      const startedAt = performance.now()

      for (const id of PLAYHEAD_LAYERS) {
        if (map.getLayer(id)) map.removeLayer(id)
      }
      for (const id of [TRACK_SOURCE, PLAYHEAD_SOURCE]) {
        if (map.getLayer(id)) map.removeLayer(id)
        if (map.getSource(id)) map.removeSource(id)
      }
      // Gradient mode needs one layer per segment, since progress is per-part.
      let extra = 0
      while (map.getLayer(`${TRACK_SOURCE}-${extra}`)) {
        map.removeLayer(`${TRACK_SOURCE}-${extra}`)
        map.removeSource(`${TRACK_SOURCE}-${extra}`)
        extra++
      }

      let featureCount = 0

      if (gradientMode === 'chunked') {
        const data = toChunkedGeoJson(variant.track, variant.segments, colorBy, bounds, chunkSize)
        featureCount = data.features.length
        map.addSource(TRACK_SOURCE, { type: 'geojson', data })
        map.addLayer({
          id: TRACK_SOURCE,
          type: 'line',
          source: TRACK_SOURCE,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-color': colorRampExpression(),
            'line-width': TRACK_WIDTH_PX,
          },
        } as unknown as LineLayerSpecification)
      } else {
        // One source and one layer per segment. `line-progress` restarts at 0
        // for every line part, so a shared expression is not merely
        // inefficient — it is wrong.
        const lines = toSegmentLines(variant.track, variant.segments)
        featureCount = lines.features.length
        lines.features.forEach((feature, index) => {
          const id = `${TRACK_SOURCE}-${index}`
          map.addSource(id, {
            type: 'geojson',
            data: feature,
            // Required for line-gradient. Also what makes geojson-vt explode
            // multi-part geometry, which is why each segment is its own source.
            lineMetrics: true,
          })
          map.addLayer({
            id,
            type: 'line',
            source: id,
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
              'line-width': TRACK_WIDTH_PX,
              'line-gradient': gradientExpression(
                variant.track,
                variant.segments[index],
                colorBy,
                bounds,
                gradientStops,
                gradientMode,
              ),
            },
          } as unknown as LineLayerSpecification)
        })
      }

      // Seeded from the *current* playhead, not with an empty collection.
      //
      // This runs inside `whenStyleReady`, i.e. some frames after mount, by
      // which time the playhead effect below has already run once and bailed on
      // a source that did not exist yet. And `playheadStore` only notifies on a
      // change, so nothing re-seeds it — the marker used to be invisible until
      // you pressed play or dragged the slider, and invisible again after every
      // basemap swap, since `setStyle` drops these layers and this rebuilds them.
      map.addSource(PLAYHEAD_SOURCE, {
        type: 'geojson',
        data: playheadCollection(variant ? resolvePlayhead(variant, playheadStore.get()) : null),
      })
      map.addLayer({
        id: PLAYHEAD_LAYERS[0],
        type: 'circle',
        source: PLAYHEAD_SOURCE,
        paint: {
          'circle-radius': PLAYHEAD_RING_PX,
          'circle-opacity': 0,
          'circle-stroke-width': PLAYHEAD_RING_WIDTH_PX,
          'circle-stroke-color': PLAYHEAD_COLOR_EXPR,
        },
      } as unknown as CircleLayerSpecification)
      map.addLayer({
        id: PLAYHEAD_LAYERS[1],
        type: 'circle',
        source: PLAYHEAD_SOURCE,
        paint: {
          'circle-radius': PLAYHEAD_CORE_PX,
          'circle-color': PLAYHEAD_COLOR_EXPR,
          'circle-stroke-width': PLAYHEAD_CORE_STROKE_PX,
          'circle-stroke-color': MAP_CHROME.playheadHalo,
        },
      } as unknown as CircleLayerSpecification)

      const ms = performance.now() - startedAt
      if (statsRef.current) {
        statsRef.current.textContent = `${gradientMode} · ${featureCount.toLocaleString()} features · style ${ms.toFixed(0)}ms`
      }
    }

    const cancelWait = whenStyleReady(map, build)

    return () => {
      cancelled = true
      cancelWait()
    }
  }, [variant, colorBy, bounds, gradientMode, gradientStops, chunkSize, basemap])

  // Playhead: one point, moved by setData. No React in this path.
  useEffect(() => {
    const move = () => {
      const map = mapRef.current
      if (!map || !variant) return
      const src = map.getSource(PLAYHEAD_SOURCE)
      if (!src || !('setData' in src)) return
      ;(src as GeoJSONSource).setData(playheadCollection(resolvePlayhead(variant, playheadStore.get())))
    }
    move()
    return playheadStore.subscribe(move)
  }, [variant])

  return (
    <div style={{ width, height, position: 'relative' }}>
      <div ref={hostRef} style={{ width, height }} />
      <MapHealthBanner message={health} />
      <div
        ref={statsRef}
        style={{
          position: 'absolute',
          left: 8,
          bottom: 8,
          padding: '2px 6px',
          borderRadius: 4,
          background: 'rgba(252, 252, 251, 0.82)',
          fontSize: 11,
          color: MAP_CHROME.playhead,
          fontVariantNumeric: 'tabular-nums',
          pointerEvents: 'none',
        }}
      />
    </div>
  )
}
