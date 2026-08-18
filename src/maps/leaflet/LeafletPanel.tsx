import { useEffect, useMemo, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'

import { normalisedValue } from '../binary'
import { toRasterTemplate } from '../basemaps'
import { fromTile256Zoom, toTile256Zoom } from '../mercator'
import {
  MAP_CHROME,
  PLAYHEAD_CORE_PX,
  PLAYHEAD_CORE_STROKE_PX,
  PLAYHEAD_RING_PX,
  PLAYHEAD_RING_WIDTH_PX,
  TRACK_WIDTH_PX,
  rampCss,
} from '../palette'
import { resolvePlayhead } from '../playhead'
import type { MapAdapterProps } from '../types'
import { playheadStore, publishView, viewIsForeign, viewStore } from '../../track/store'

/**
 * Leaflet with the canvas renderer — the no-WebGL, raster-tile baseline.
 *
 * Two things this panel is here to show.
 *
 * **Bucketing is the right way to colour, and it does not fix the problem.**
 * `Canvas._updatePoly` issues one `beginPath()`/`stroke()` per *layer*
 * regardless of how many parts it holds, so N colour buckets cost N strokes
 * rather than N-per-vertex. (Leaflet's own source carries a TODO asking for
 * exactly this optimisation across features.) But the bottleneck is upstream:
 * `Polyline._projectLatlngs` calls `latLngToLayerPoint` per vertex and
 * allocates a `Point` object for each, on **every zoom**, and it runs *before*
 * `_clipPoints` and `_simplifyPoints`. So `smoothFactor` cannot help either —
 * simplification happens after the allocation it would need to avoid.
 *
 * **Therefore this is the one adapter that gets pre-decimated data**, from the
 * worker, regardless of the LOD control. That asymmetry is the finding, not a
 * thumb on the scale — and the panel prints the point count it was given so the
 * handicap is visible rather than hidden.
 *
 * Written against Leaflet's imperative API rather than react-leaflet: the
 * component boundary buys nothing here and react-leaflet 5 guards
 * re-initialisation with a ref that survives a StrictMode remount, which makes
 * "did this actually tear down" harder to reason about, not easier.
 */

/** Enough buckets for the ramp to read as continuous at a 2.5px line width,
 *  few enough that the stroke count stays trivial. */
const BUCKETS = 12

export function LeafletPanel({ panelId, track, bounds, basemap, colorBy, width, height }: MapAdapterProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<L.Map | null>(null)
  const tileRef = useRef<L.TileLayer | null>(null)
  const trackGroupRef = useRef<L.LayerGroup | null>(null)
  // The marker lives in its own group, not in the track group. The track group
  // is cleared and rebuilt whenever `colorBy` changes, and a marker parked in
  // there was destroyed and re-created at index 0 by that rebuild — so changing
  // the colour control silently threw the playhead back to the session start.
  const playheadGroupRef = useRef<L.LayerGroup | null>(null)
  const playheadRendererRef = useRef<L.Canvas | null>(null)
  const ringRef = useRef<L.CircleMarker | null>(null)
  const coreRef = useRef<L.CircleMarker | null>(null)

  // Leaflet always draws the pre-reduced variant. See the note above.
  const variant = track?.leaflet ?? null

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const v = viewStore.get()
    const map = L.map(host, {
      // A canvas renderer is the only way this library gets near the others.
      // The padding keeps geometry alive slightly outside the viewport so a pan
      // does not re-stroke from scratch at the edge.
      renderer: L.canvas({ padding: 0.5 }),
      center: [v.latitude, v.longitude],
      // Leaflet measures zoom against 256 px tiles, the shared camera against
      // MapLibre's 512. One level apart — see src/maps/mercator.ts.
      zoom: toTile256Zoom(v.zoom),
      preferCanvas: true,
      zoomControl: false,
      // Leaflet snaps zoom to whole levels by default (`zoomSnap: 1`), so a
      // shared camera at zoom 15.41 would land here at 15 — a 30% scale
      // difference from every other panel, which quietly invalidates the
      // side-by-side comparison. 0 disables snapping entirely.
      zoomSnap: 0,
      zoomDelta: 0.25,
      wheelPxPerZoomLevel: 120,
    })
    mapRef.current = map

    const group = L.layerGroup().addTo(map)
    trackGroupRef.current = group
    // The marker gets its own canvas in `markerPane` (z-index 600) rather than
    // sharing the track's in `overlayPane` (400). Within one canvas renderer
    // Leaflet paints in the order layers were added, so a track rebuild — which
    // happens on every colour change — would otherwise re-add the polylines
    // *after* the marker and paint straight over it. A higher pane cannot be
    // beaten by add order.
    playheadRendererRef.current = L.canvas({ padding: 0.5, pane: 'markerPane' })
    playheadGroupRef.current = L.layerGroup().addTo(map)

    const onMove = () => {
      const c = map.getCenter()
      publishView(panelId, {
        longitude: c.lng,
        latitude: c.lat,
        zoom: fromTile256Zoom(map.getZoom()),
        // Leaflet has neither. Publishing the current shared values keeps the
        // camera round-trip lossless when another library owns them.
        bearing: viewStore.get().bearing,
        pitch: viewStore.get().pitch,
      })
    }
    map.on('move zoom', onMove)

    return () => {
      map.off('move zoom', onMove)
      map.remove()
      mapRef.current = null
      trackGroupRef.current = null
      playheadGroupRef.current = null
      playheadRendererRef.current = null
      ringRef.current = null
      coreRef.current = null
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
    const observer = new ResizeObserver(() => mapRef.current?.invalidateSize({ animate: false }))
    observer.observe(host)
    return () => observer.disconnect()
  }, [])

  // Basemap.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (tileRef.current) {
      tileRef.current.remove()
      tileRef.current = null
    }
    const raster = toRasterTemplate(basemap)
    tileRef.current = L.tileLayer(raster.url, {
      attribution: raster.attribution,
      maxZoom: raster.maxZoom,
      // Leaflet cannot render a vector style at all; the registry falls back to
      // OSM raster for the two vector entries. That asymmetry is real and the
      // panel notes say so.
    }).addTo(map)
    tileRef.current.bringToBack()
  }, [basemap])

  useEffect(() => {
    return viewStore.subscribe(() => {
      const map = mapRef.current
      if (!map || !viewIsForeign(panelId)) return
      const v = viewStore.get()
      map.setView([v.latitude, v.longitude], toTile256Zoom(v.zoom), { animate: false })
    })
  }, [panelId])

  const summary = useMemo(() => {
    if (!variant) return ''
    return `${variant.track.time.length.toLocaleString()} pts (pre-decimated) · ${BUCKETS} buckets`
  }, [variant])

  // One multi-polyline per colour bucket.
  useEffect(() => {
    const group = trackGroupRef.current
    if (!group || !variant) return
    group.clearLayers()

    const buckets: L.LatLngExpression[][][] = Array.from({ length: BUCKETS }, () => [])
    const { track: t, segments } = variant

    for (const seg of segments) {
      let runBucket = -1
      let run: L.LatLngExpression[] = []
      for (let i = seg.start; i < seg.end; i++) {
        const u = normalisedValue(t, i, colorBy, bounds)
        const b = Math.max(0, Math.min(BUCKETS - 1, Math.floor(u * BUCKETS)))
        if (b !== runBucket) {
          // Close the previous run and start the next one *at the same vertex*,
          // or the line has a gap at every colour change.
          if (run.length >= 2 && runBucket >= 0) buckets[runBucket].push(run)
          run = run.length > 0 ? [run[run.length - 1]] : []
          runBucket = b
        }
        run.push([t.lat[i], t.lon[i]])
      }
      if (run.length >= 2 && runBucket >= 0) buckets[runBucket].push(run)
    }

    for (let b = 0; b < BUCKETS; b++) {
      if (buckets[b].length === 0) continue
      L.polyline(buckets[b], {
        color: rampCss((b + 0.5) / BUCKETS),
        weight: TRACK_WIDTH_PX,
        // Simplification runs after projection, so this saves nothing here —
        // left at 0 so the panel measures the renderer rather than Leaflet's
        // own reduction.
        smoothFactor: 0,
        interactive: false,
      }).addTo(group)
    }
  }, [variant, colorBy, bounds])

  // The marker: created *and* positioned here, from the live playhead, so there
  // is no window in which it exists at the wrong place.
  useEffect(() => {
    const group = playheadGroupRef.current
    if (!group || !variant) return
    group.clearLayers()

    const start = resolvePlayhead(variant, playheadStore.get())
    if (!start) return

    const renderer = playheadRendererRef.current ?? undefined
    const ring = L.circleMarker([start.lat, start.lon], {
      renderer,
      radius: PLAYHEAD_RING_PX,
      color: start.inGap ? MAP_CHROME.playheadGap : MAP_CHROME.playhead,
      weight: PLAYHEAD_RING_WIDTH_PX,
      fill: false,
      interactive: false,
    }).addTo(group)
    const core = L.circleMarker([start.lat, start.lon], {
      renderer,
      radius: PLAYHEAD_CORE_PX,
      color: MAP_CHROME.playheadHalo,
      weight: PLAYHEAD_CORE_STROKE_PX,
      fillColor: start.inGap ? MAP_CHROME.playheadGap : MAP_CHROME.playhead,
      fillOpacity: 1,
      interactive: false,
    }).addTo(group)
    ringRef.current = ring
    coreRef.current = core

    let wasInGap = start.inGap
    const move = () => {
      const fix = resolvePlayhead(variant, playheadStore.get())
      if (!fix) return
      ring.setLatLng([fix.lat, fix.lon])
      core.setLatLng([fix.lat, fix.lon])
      // Restyling is the expensive half of a Leaflet vector update, so it only
      // happens on the edge, not on every frame of a dropout.
      if (fix.inGap !== wasInGap) {
        wasInGap = fix.inGap
        const colour = fix.inGap ? MAP_CHROME.playheadGap : MAP_CHROME.playhead
        ring.setStyle({ color: colour })
        core.setStyle({ fillColor: colour })
      }
    }
    const unsubscribe = playheadStore.subscribe(move)

    return () => {
      unsubscribe()
      group.clearLayers()
      ringRef.current = null
      coreRef.current = null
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
          zIndex: 500,
          padding: '2px 6px',
          borderRadius: 4,
          background: 'rgba(252, 252, 251, 0.82)',
          fontSize: 11,
          color: MAP_CHROME.playhead,
          fontVariantNumeric: 'tabular-nums',
          pointerEvents: 'none',
        }}
      >
        {summary}
      </div>
    </div>
  )
}
