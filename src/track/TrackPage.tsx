import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Layout, Space, Typography, theme } from 'antd'

import { MAP_FLIGHT_DURATION_MS, MapFlightAbortedError, runMapFlight, runPlaybackBench } from '../bench/mapFlight'
import { trackStore, useTrackData, variantFor, type TrackLod } from '../data/useTrackData'
import { DEFAULT_DURATION_MS, DEFAULT_SEED } from '../data/session'
import { useStore } from '../lib/store'
import { basemapById, DEFAULT_BASEMAP, type BasemapId } from '../maps/basemaps'
import { fitBbox } from '../maps/mercator'
import { MAP_HEIGHT, MAP_WIDTH, type ColorBy } from '../maps/palette'
import { resolvePlayhead } from '../maps/playhead'
import { MAP_LIBRARIES, mapLibraryById } from '../maps/registry'
import type { GradientMode } from '../maps/types'
import { MapPanel } from './MapPanel'
import { PlaybackBar } from './PlaybackBar'
import { TrackControlBar, type TrackControlState } from './TrackControlBar'
import { TrackScorecard, type MapBenchStats } from './TrackScorecard'
import { activeMapStore, playheadStore, publishView, viewStore, type MapView } from './store'
import type { TrackSpec } from '../data/worker/trackProtocol'

const { Header, Content, Footer } = Layout
const { Title, Paragraph, Text } = Typography

/** Served by scripts/seed-data.mjs from the tracked seed NMEA in data/. */
const SEED_NMEA_URL = '/data/raw_gps_log-21-49-44-000.txt'

const DEFAULT_STATE: TrackControlState = {
  library: 'deckgl',
  rateHz: 1,
  durationMs: DEFAULT_DURATION_MS,
  maxGapMs: 5_000,
  lod: 'full',
  basemap: DEFAULT_BASEMAP,
  colorBy: 'speed',
  trailSeconds: 600,
  follow: false,
  interleaved: false,
  aggregation: 'none',
  gradientMode: 'chunked',
  gradientStops: 256,
  chunkSize: 32,
}

/** Slack around the bounding box so the track is not flush to the panel edge. */
const FIT_PADDING = 1.15

export function TrackPage() {
  const { token } = theme.useToken()
  const [state, setState] = useState<TrackControlState>(DEFAULT_STATE)
  const [stats, setStats] = useState<Record<string, MapBenchStats | null>>({})
  const [benchmarking, setBenchmarking] = useState(false)
  const [benchError, setBenchError] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  // Memoised: a fresh object identity here would tear down the worker and
  // rebuild the whole multi-day track on every render.
  const spec = useMemo<TrackSpec>(
    () => ({
      rateHz: state.rateHz,
      durationMs: state.durationMs,
      seed: DEFAULT_SEED,
      maxGapMs: state.maxGapMs,
      simplifyM: 2,
      leafletTargetPoints: 30_000,
    }),
    [state.rateHz, state.durationMs, state.maxGapMs],
  )

  const { meta, error, initialising } = useTrackData(spec, SEED_NMEA_URL)
  const track = useStore(trackStore)

  const onChange = useCallback((patch: Partial<TrackControlState>) => {
    setState((prev) => ({ ...prev, ...patch }))
  }, [])

  /** Frame the whole track. Also the initial camera, once the worker reports. */
  const fitTrack = useCallback(() => {
    const loaded = trackStore.get()
    if (!loaded) return
    const { longitude, latitude, zoom } = fitBbox(loaded.meta.bbox, MAP_WIDTH, MAP_HEIGHT, FIT_PADDING)
    publishView('page', { longitude, latitude, zoom, bearing: 0, pitch: 0 })
  }, [])

  // Frame the track as soon as it lands, and park the playhead at the start.
  useEffect(() => {
    if (!track) return
    fitTrack()
    playheadStore.set(track.bounds.t0)
  }, [track, fitTrack])

  useEffect(() => () => abortRef.current?.abort(), [])

  const runOne = useCallback(
    async (id: string, signal: AbortSignal): Promise<MapBenchStats> => {
      const loaded = trackStore.get()
      activeMapStore.set(id)
      try {
        const start: MapView = { ...viewStore.get() }
        const flight = await runMapFlight({
          start,
          onFrame: (v) => publishView('bench', v),
          signal,
        })
        publishView('bench', start)

        const playback = loaded
          ? await runPlaybackBench({
              t0: loaded.bounds.t0,
              t1: loaded.bounds.t1,
              rate: 20_000,
              durationMs: 4000,
              onFrame: (t) => playheadStore.set(t),
              signal,
            })
          : null

        return { flight, playback }
      } finally {
        activeMapStore.set(null)
      }
    },
    [],
  )

  const onRunBenchmark = useCallback(
    async (id: string) => {
      if (benchmarking) return
      setBenchmarking(true)
      setBenchError(null)
      const controller = new AbortController()
      abortRef.current = controller
      try {
        const result = await runOne(id, controller.signal)
        setStats((prev) => ({ ...prev, [id]: result }))
      } catch (err) {
        if (err instanceof MapFlightAbortedError) setBenchError(err.message)
        else setBenchError(String(err))
      } finally {
        setBenchmarking(false)
      }
    },
    [benchmarking, runOne],
  )

  /**
   * Every library in turn.
   *
   * Each has to be *mounted* to be measured, and mounting is what the `library`
   * control does — so this drives that control and waits for the panel to
   * settle before starting its flight. A shorter wait measures tile loading and
   * first paint rather than steady-state rendering.
   */
  const onRunAll = useCallback(async () => {
    if (benchmarking) return
    setBenchmarking(true)
    setBenchError(null)
    const controller = new AbortController()
    abortRef.current = controller

    try {
      for (const lib of MAP_LIBRARIES) {
        if (controller.signal.aborted) break
        setState((prev) => ({ ...prev, library: lib.id }))
        await new Promise((resolve) => setTimeout(resolve, 1500))
        if (controller.signal.aborted) break
        const result = await runOne(lib.id, controller.signal)
        setStats((prev) => ({ ...prev, [lib.id]: result }))
      }
    } catch (err) {
      if (err instanceof MapFlightAbortedError) setBenchError(err.message)
      else setBenchError(String(err))
    } finally {
      setBenchmarking(false)
    }
  }, [benchmarking, runOne])

  const def = mapLibraryById(state.library)
  const basemap = basemapById(state.basemap)
  const variant = track ? (state.library === 'leaflet' ? track.leaflet : variantFor(track, state.lod)) : null
  // Memoised: `bounds` is a dependency of every adapter's layer-build effect, so
  // a fresh object literal per render would rebuild all the GPU geometry on
  // every render — including the 60/s renders a benchmark provokes.
  const bounds = useMemo(() => track?.bounds ?? { t0: 0, t1: 1 }, [track])
  const dropouts = useMemo(() => track?.dropouts ?? [], [track])

  /** Put the marker in the middle of the panel, at whatever zoom is current.
   *  Deliberately not a zoom change: `Fit track` is the control that reframes,
   *  and a button that silently changed scale would break the A/B. */
  const centreOnDevice = useCallback(() => {
    if (!variant) return
    const fix = resolvePlayhead(variant, playheadStore.get())
    if (!fix) return
    publishView('page', { ...viewStore.get(), longitude: fix.lon, latitude: fix.lat })
  }, [variant])

  /**
   * Follow mode.
   *
   * At a two-day fit the device covers a few pixels a second, which is most of
   * why playback does not read as motion — the marker is moving, the frame is
   * not. Holding the camera on it turns the same playback into something you
   * can actually watch.
   *
   * Suppressed while a benchmark is in flight: `runMapFlight` drives this very
   * store through `publishView('bench', …)`, and a second writer would corrupt
   * both the scripted path and the frame times measured against it.
   */
  useEffect(() => {
    if (!state.follow || !variant || benchmarking) return
    const recentre = () => {
      if (activeMapStore.get() !== null) return
      const fix = resolvePlayhead(variant, playheadStore.get())
      if (!fix) return
      publishView('follow', { ...viewStore.get(), longitude: fix.lon, latitude: fix.lat })
    }
    recentre()
    return playheadStore.subscribe(recentre)
  }, [state.follow, variant, benchmarking])

  /** Any real input over the map hands the camera back to the user. */
  const onUserGesture = useCallback(() => {
    setState((prev) => (prev.follow ? { ...prev, follow: false } : prev))
  }, [])

  return (
    <Layout style={{ flex: 1 }}>
      <Header
        style={{
          background: token.colorBgContainer,
          height: 'auto',
          padding: token.paddingSM,
          lineHeight: 1.4,
        }}
      >
        <Title level={4} style={{ margin: 0 }}>
          GPS track map-library shootout
        </Title>
        <Paragraph type="secondary" style={{ margin: 0, fontSize: token.fontSizeSM }}>
          One track, one camera, one library at a time. Judging whether a two-day speed-coloured path stays
          interactive, how each library expresses per-vertex colour, and what a playhead costs.
        </Paragraph>
        <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
          <b>Switching library keeps the camera</b>, so flipping between two panels is a direct A/B on the same frame.
          Only one map is mounted at a time — five live WebGL contexts is close enough to the browser's ceiling that it
          would start evicting them silently.
        </Text>
      </Header>

      <Content style={{ padding: token.paddingSM }}>
        <Space orientation="vertical" size={token.marginSM} style={{ width: '100%' }}>
          <TrackControlBar
            state={state}
            meta={meta}
            busy={benchmarking}
            onChange={onChange}
            onFit={fitTrack}
            onCentre={centreOnDevice}
            onRunAll={onRunAll}
          />

          {error && <Alert type="error" showIcon title="Track worker failed" description={error} />}

          {benchError && (
            <Alert
              type="warning"
              showIcon
              closable
              title="Benchmark did not complete"
              description={benchError}
              onClose={() => setBenchError(null)}
            />
          )}

          {initialising && (
            <Text type="secondary">
              Building {(state.durationMs / 3600_000).toFixed(0)} h at {state.rateHz} Hz…
            </Text>
          )}

          <PlaybackBar
            bounds={bounds}
            dropouts={dropouts}
            disabled={!track}
            trailSeconds={state.trailSeconds}
            onTrailChange={(trailSeconds) => onChange({ trailSeconds })}
          />

          <MapPanel
            def={def}
            stats={stats[def.id] ?? null}
            benchmarking={benchmarking}
            onRunBenchmark={onRunBenchmark}
            onUserGesture={onUserGesture}
            adapter={{
              panelId: def.id,
              variant,
              track,
              bounds,
              basemap,
              colorBy: state.colorBy as ColorBy,
              trailSeconds: state.trailSeconds,
              interleaved: state.interleaved,
              aggregation: state.aggregation,
              gradientMode: state.gradientMode as GradientMode,
              gradientStops: state.gradientStops,
              chunkSize: state.chunkSize,
              width: MAP_WIDTH,
              height: MAP_HEIGHT,
            }}
          />

          <TrackScorecard stats={stats} />
        </Space>
      </Content>

      <Footer style={{ padding: token.paddingSM, textAlign: 'center' }}>
        <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
          Camera flight is {(MAP_FLIGHT_DURATION_MS / 1000).toFixed(1)} s of scripted zoom, pan and rotate. Read the
          numbers from a production build.
        </Text>
      </Footer>
    </Layout>
  )
}

/** Re-exported so the route file does not need to know the control shape. */
export type { TrackLod, BasemapId }
