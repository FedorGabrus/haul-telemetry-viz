import { useCallback, useEffect, useMemo, useRef } from 'react'
import Map, { useControl, type MapRef } from 'react-map-gl/maplibre'
import { MapboxOverlay, type MapboxOverlayProps } from '@deck.gl/mapbox'
import { PathLayer, ScatterplotLayer } from '@deck.gl/layers'
import { TripsLayer } from '@deck.gl/geo-layers'
import { HeatmapLayer, HexagonLayer } from '@deck.gl/aggregation-layers'
import type { Layer } from '@deck.gl/core'
import 'maplibre-gl/dist/maplibre-gl.css'
// Side-effect import, and it must come before any MapLibre Map is constructed:
// without it MapLibre 6's worker 404s and every worker-parsed source — vector
// basemaps included — silently never draws.
import '../maplibreWorker'

import { packColors, packTrack } from '../binary'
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
  hexRgb,
} from '../palette'
import { resolvePlayhead, type PlayheadFix } from '../playhead'
import type { MapAdapterProps } from '../types'
import { playheadStore, publishView, viewIsForeign, viewStore, type MapView } from '../../track/store'

/**
 * deck.gl over MapLibre.
 *
 * The only adapter here that draws the whole two-day track from one binary
 * payload in a single draw call. `PathLayer` in binary mode takes the typed
 * arrays more or less as the worker produced them, so per-vertex speed colour
 * costs no feature explosion — which is the thing every other library on this
 * page has to work around.
 */

const PLAYHEAD_RGB = hexRgb(MAP_CHROME.playhead)
const PLAYHEAD_GAP_RGB = hexRgb(MAP_CHROME.playheadGap)
const HALO_RGB = hexRgb(MAP_CHROME.playheadHalo)
const TRAIL_RGB = hexRgb(MAP_CHROME.trail)

/**
 * `MapboxOverlay` as a react-map-gl control.
 *
 * Layers arrive as a *builder*, not as a prop, and the overlay owns the
 * playhead subscription itself. Both of those are deliberate.
 *
 * `TripsLayer.currentTime` is a layer prop, so advancing the playhead means
 * rebuilding the layers — but the playhead moves every frame, which is exactly
 * why it lives in a store instead of React state. Pushing from an effect in the
 * parent instead does not work either: this component calls `setProps` on every
 * render, so the next render would clobber the pushed layers with whatever was
 * current when it last rendered. One builder, called from both paths, has no
 * such race.
 */
function DeckOverlay({
  getLayers,
  ...props
}: Omit<MapboxOverlayProps, 'layers'> & { interleaved: boolean; getLayers: () => Layer[] }) {
  const overlay = useControl<MapboxOverlay>(
    () => new MapboxOverlay({ ...props, layers: getLayers() }),
    // Recreating the overlay on an `interleaved` change is required, not
    // cosmetic: the flag decides which GL context the layers are built against
    // and cannot be changed on a live instance.
    { position: 'top-left' },
  )

  overlay.setProps({ ...props, layers: getLayers() })

  useEffect(() => {
    const apply = () => overlay.setProps({ layers: getLayers() })
    apply()
    return playheadStore.subscribe(apply)
  }, [overlay, getLayers])

  return null
}

/**
 * The marker, as two concentric `ScatterplotLayer`s — the same ring-plus-core
 * the other four adapters draw, from the same shared constants, so no library
 * wins this comparison by drawing a bigger dot.
 *
 * Pixel units throughout: a metre-sized marker would vanish at the zoom that
 * frames a two-day track and swamp the screen at street level.
 */
function playheadLayers(fix: PlayheadFix): Layer[] {
  const rgb = fix.inGap ? PLAYHEAD_GAP_RGB : PLAYHEAD_RGB
  const data = [fix]
  const getPosition = (d: PlayheadFix): [number, number] => [d.lon, d.lat]

  return [
    new ScatterplotLayer<PlayheadFix>({
      id: 'playhead-ring',
      data,
      getPosition,
      radiusUnits: 'pixels',
      lineWidthUnits: 'pixels',
      stroked: true,
      filled: false,
      getRadius: PLAYHEAD_RING_PX,
      getLineWidth: PLAYHEAD_RING_WIDTH_PX,
      getLineColor: rgb,
      pickable: false,
    }),
    new ScatterplotLayer<PlayheadFix>({
      id: 'playhead-core',
      data,
      getPosition,
      radiusUnits: 'pixels',
      lineWidthUnits: 'pixels',
      stroked: true,
      filled: true,
      getRadius: PLAYHEAD_CORE_PX,
      getFillColor: rgb,
      getLineColor: HALO_RGB,
      getLineWidth: PLAYHEAD_CORE_STROKE_PX,
      pickable: false,
    }),
  ]
}

export function DeckGlPanel({
  panelId,
  variant,
  bounds,
  basemap,
  colorBy,
  trailSeconds,
  interleaved,
  aggregation,
  width,
  height,
}: MapAdapterProps) {
  const mapRef = useRef<MapRef | null>(null)

  // deck.gl draws the track on its own canvas, so this panel keeps working
  // even when MapLibre underneath it is not — which is exactly how a dead
  // MapLibre worker stayed invisible here. See ../mapHealth.
  const health = useMapHealth(useCallback(() => mapRef.current?.getMap() ?? null, []))

  // Binary packing is the expensive part and depends only on geometry, so it is
  // memoised separately from colour — changing `colorBy` must not re-pack
  // 170k positions.
  const binary = useMemo(
    () => (variant ? packTrack(variant.track, variant.segments, bounds.t0) : null),
    [variant, bounds.t0],
  )

  const colors = useMemo(
    () => (variant ? packColors(variant.track, variant.segments, colorBy, bounds) : null),
    [variant, colorBy, bounds],
  )

  // Apply foreign camera moves; ignore our own echo.
  useEffect(() => {
    const apply = () => {
      const map = mapRef.current
      if (!map || !viewIsForeign(panelId)) return
      const v = viewStore.get()
      map.jumpTo({ center: [v.longitude, v.latitude], zoom: v.zoom, bearing: v.bearing, pitch: v.pitch })
    }
    return viewStore.subscribe(apply)
  }, [panelId])


  const initial = viewStore.get()

  // Binary payloads get one stable object identity each.
  //
  // `buildLayers` is re-run on every playhead tick, and deck.gl compares the
  // `data` prop by identity before deciding whether to re-generate attributes.
  // A fresh object literal per tick therefore re-uploads ~170k vertices at
  // playback rate. Memoising here costs nothing and is the difference between
  // the marker gliding and the marker stepping.
  const pathData = useMemo(
    () =>
      binary && colors
        ? {
            length: binary.pathCount,
            startIndices: binary.startIndices,
            attributes: {
              getPath: { value: binary.positions, size: 2 },
              getColor: { value: colors, size: 4 },
            },
          }
        : null,
    [binary, colors],
  )

  // The trail deliberately carries no colour attribute: see the TripsLayer below.
  const trailData = useMemo(
    () =>
      binary
        ? {
            length: binary.pathCount,
            startIndices: binary.startIndices,
            attributes: {
              getPath: { value: binary.positions, size: 2 },
              // Seconds since session start, one per vertex. Epoch ms cannot
              // survive the float32 storage TripsLayer uses.
              getTimestamps: { value: binary.timestamps, size: 1 },
            },
          }
        : null,
    [binary],
  )

  const pointData = useMemo(
    () =>
      binary
        ? { length: binary.vertexCount, attributes: { getPosition: { value: binary.positions, size: 2 } } }
        : null,
    [binary],
  )

  // Built as a function rather than a memo because it depends on the playhead,
  // which lives in a store and changes at frame rate. See the playhead effect.
  const buildLayers = useCallback((): Layer[] => {
    const layers: Layer[] = []

    if (pathData && trailData && pointData) {
      if (aggregation === 'none') {
        layers.push(
          new PathLayer({
            id: 'track',
            data: pathData,
            // `_pathType: 'open'` skips normalisation *and* marks each path's
            // last vertex invalid, so the gap-split segments come out with no
            // connector line across the dropouts. `_normalize` is a
            // PolygonLayer prop and does nothing here.
            _pathType: 'open',
            positionFormat: 'XY',
            widthUnits: 'pixels',
            getWidth: TRACK_WIDTH_PX,
            widthMinPixels: 1,
            capRounded: true,
            jointRounded: true,
            pickable: false,
          }),
        )

        const playSeconds = (playheadStore.get() - bounds.t0) / 1000
        layers.push(
          new TripsLayer({
            id: 'playhead-trail',
            data: trailData,
            _pathType: 'open',
            positionFormat: 'XY',
            currentTime: playSeconds,
            trailLength: trailSeconds,
            fadeTrail: true,
            // A constant colour, not the speed ramp. Drawing the trail with the
            // same `getColor` as the PathLayer under it — which is what this
            // did — makes it a 2.2x wider redraw of the line in the identical
            // colours, so the one thing on the panel that is supposed to say
            // "this is the recent past" was invisible by construction.
            getColor: TRAIL_RGB,
            widthUnits: 'pixels',
            getWidth: TRACK_WIDTH_PX * 2.2,
            widthMinPixels: 2,
            capRounded: true,
            jointRounded: true,
            pickable: false,
          }),
        )
      } else if (aggregation === 'heatmap') {
        layers.push(
          new HeatmapLayer({
            id: 'dwell-heat',
            data: pointData,
            getWeight: 1,
            radiusPixels: 30,
            intensity: 1,
            threshold: 0.03,
            colorRange: RAMP.map((c) => [...c]) as unknown as [number, number, number][],
          }),
        )
      } else {
        layers.push(
          new HexagonLayer({
            id: 'dwell-hex',
            data: pointData,
            radius: 12,
            elevationScale: 0.6,
            extruded: true,
            coverage: 0.9,
            colorRange: RAMP.slice(1).map((c) => [...c]) as unknown as [number, number, number][],
          }),
        )
      }
    }

    // Last, and in every aggregation mode. The dwell views answer "where did it
    // spend time", which is not an answer to "where is it now" — and previously
    // they had no playhead at all.
    const fix = variant ? resolvePlayhead(variant, playheadStore.get()) : null
    if (fix) layers.push(...playheadLayers(fix))

    return layers
  }, [pathData, trailData, pointData, variant, aggregation, bounds.t0, trailSeconds])


  return (
    <div style={{ width, height, position: 'relative' }}>
      <Map
        ref={mapRef}
        initialViewState={initial}
        mapStyle={toMaplibreStyle(basemap)}
        style={{ width, height }}
        attributionControl={{ compact: true }}
        onMove={(e) => {
          const v: MapView = {
            longitude: e.viewState.longitude,
            latitude: e.viewState.latitude,
            zoom: e.viewState.zoom,
            bearing: e.viewState.bearing,
            pitch: e.viewState.pitch,
          }
          publishView(panelId, v)
        }}
      >
        <DeckOverlay
          key={interleaved ? 'interleaved' : 'overlaid'}
          interleaved={interleaved}
          getLayers={buildLayers}
        />
      </Map>
      <MapHealthBanner message={health} />
      <div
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
      >
        {interleaved ? 'interleaved' : 'overlaid'} · {binary?.vertexCount.toLocaleString() ?? '—'} vtx ·{' '}
        {binary?.pathCount ?? 0} paths
      </div>
    </div>
  )
}
