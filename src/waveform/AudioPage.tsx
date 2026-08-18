import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Flex, Layout, Space, Spin, Typography, theme } from 'antd'

import { runFlight, FlightAbortedError } from '../bench/flightPath'
import { runPlaybackBench, BenchAbortedError } from '../bench/playbackBench'
import { buildAnnotations } from '../data/annotations'
import { CYCLE_MS, DEFAULT_SEED, SESSION_START_MS } from '../data/session'
import { useAudioData, audioStore } from '../data/useAudioData'
import type { AudioSpec } from '../data/worker/audioProtocol'
import { useStore } from '../lib/store'
import { WAVE_HEIGHT, WAVE_WIDTH } from '../audio/palette'
import { modeForDuration } from '../audio/presets'
import { AUDIO_LIBRARIES, audioLibraryById } from '../audio/registry'
import {
  activeAudioStore,
  clampSpan,
  playheadStore,
  publishRange,
  rangeStore,
  setMinSpan,
} from '../audio/store'
import type { TiledPeaks } from '../audio/peaks'
import { AudioControlBar, type AudioControlState } from './AudioControlBar'
import { AudioPanel } from './AudioPanel'
import { AudioScorecard, type AudioBenchStats } from './AudioScorecard'
import { AudioTransport } from './AudioTransport'

const { Header, Content, Footer } = Layout
const { Title, Paragraph, Text } = Typography

/** Served by scripts/seed-data.mjs from the tracked mic segment in data/. */
const MIC_URL = '/data/mic-21-49-46-000.opus'

const DEFAULT_STATE: AudioControlState = {
  library: 'wavesurfer',
  durationMs: 300_000,
  resolution: 10,
  density: 50,
  showAnnotations: true,
  showOverview: true,
}

export function AudioPage() {
  const { token } = theme.useToken()
  const [state, setState] = useState<AudioControlState>(DEFAULT_STATE)
  const [stats, setStats] = useState<Record<string, AudioBenchStats | null>>({})
  const [benchmarking, setBenchmarking] = useState(false)
  const [benchError, setBenchError] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  // State rather than a ref: the adapter needs to re-render when the element
  // appears, and a ref read during render never would. See `AudioTransport`.
  const [media, setMedia] = useState<HTMLAudioElement | null>(null)

  // Memoised: a fresh identity here would tear down the worker and rebuild the
  // whole tiled buffer on every render — 69 MB of it at the top of the ladder.
  const spec = useMemo<AudioSpec>(
    () => ({
      durationMs: state.durationMs,
      startMs: SESSION_START_MS,
      seed: DEFAULT_SEED,
      resolution: state.resolution,
    }),
    [state.durationMs, state.resolution],
  )

  const { meta, error, initialising, stage } = useAudioData(spec, MIC_URL)
  const loaded = useStore(audioStore)
  const mode = modeForDuration(state.durationMs)

  /** Seconds, not epoch ms — see `src/audio/store.ts`. */
  const bounds = useMemo(
    () => ({ t0: 0, t1: meta ? (meta.range.t1 - meta.range.t0) / 1000 : 1 }),
    [meta],
  )

  const peaks = useMemo<TiledPeaks | null>(
    () =>
      loaded
        ? {
            data: loaded.peaks,
            columns: loaded.columns,
            secondsPerColumn: loaded.secondsPerColumn,
            durationSec: loaded.columns * loaded.secondsPerColumn,
          }
        : null,
    [loaded],
  )

  /**
   * The zoom floor, republished whenever the resolution changes.
   *
   * One peaks column per pixel. Below that there is no more detail for any
   * panel, and for peaks.js there is an exception — see `clampSpan`.
   */
  useEffect(() => {
    if (!loaded) return
    setMinSpan(loaded.secondsPerColumn * WAVE_WIDTH)
  }, [loaded])

  /**
   * Frame the session as soon as it lands, and park the playhead at the start.
   *
   * One haul cycle, not one segment. The duty cycle puts the first five minutes
   * of every twenty in `idle`, so a 300 s opening window lands entirely inside
   * the quietest stretch of the session and every panel comes up showing a flat
   * line — which reads as "this library cannot draw" rather than "the truck was
   * parked". A full cycle opens on idle, haul and dump together, which is the
   * shape the comparison is actually about.
   */
  useEffect(() => {
    if (!loaded) return
    const span = Math.min(bounds.t1, CYCLE_MS / 1000)
    publishRange('page', clampSpan({ t0: 0, t1: span }, bounds))
    playheadStore.set(0)
  }, [loaded, bounds])

  useEffect(() => () => abortRef.current?.abort(), [])

  const onChange = useCallback((patch: Partial<AudioControlState>) => {
    setState((prev) => ({ ...prev, ...patch }))
  }, [])

  /**
   * Regions, in seconds.
   *
   * `buildAnnotations` is unit-agnostic — it divides whatever span it is given —
   * so the chart page's mic-boundary generator serves this page unchanged. That
   * is the point of it being shared: the bands a waveform draws and the bands a
   * chart draws are the same bands, from the same anchors.
   */
  const annotations = useMemo(
    () => buildAnnotations({ range: bounds, density: state.density, clockGaps: [] }),
    [bounds, state.density],
  )

  const boundaries = useMemo(
    () => annotations.filter((a) => a.kind === 'line').map((a) => a.t0),
    [annotations],
  )

  const runOne = useCallback(
    async (id: string, signal: AbortSignal): Promise<AudioBenchStats> => {
      activeAudioStore.set(id)
      try {
        // Let the gate and the paused panels settle before measuring.
        await new Promise((resolve) => requestAnimationFrame(resolve))

        const start = rangeStore.get()
        const flight = await runFlight({
          start,
          bounds,
          signal,
          onFrame: (range) => publishRange('bench', clampSpan(range, bounds)),
        })
        publishRange('bench', start)

        const playback = await runPlaybackBench({
          t0: bounds.t0,
          t1: bounds.t1,
          rate: Math.max(1, (bounds.t1 - bounds.t0) / 4),
          durationMs: 4000,
          onFrame: (t) => playheadStore.set(t),
          signal,
        })

        return { flight, playback }
      } finally {
        activeAudioStore.set(null)
      }
    },
    [bounds],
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
        if (err instanceof BenchAbortedError || err instanceof FlightAbortedError) setBenchError(err.message)
        else setBenchError(String(err))
      } finally {
        setBenchmarking(false)
      }
    },
    [benchmarking, runOne],
  )

  /** Every library in turn. Each has to be *mounted* to be measured, and
   *  mounting is what the library control does — so this drives that control and
   *  waits for the panel to settle. A shorter wait would measure construction
   *  rather than steady-state rendering, which for wavesurfer means measuring
   *  `Decoder.createBuffer` allocating the whole peaks set. */
  const onRunAll = useCallback(async () => {
    if (benchmarking) return
    setBenchmarking(true)
    setBenchError(null)
    const controller = new AbortController()
    abortRef.current = controller

    try {
      for (const lib of AUDIO_LIBRARIES) {
        if (controller.signal.aborted) break
        setState((prev) => ({ ...prev, library: lib.id }))
        await new Promise((resolve) => setTimeout(resolve, 1500))
        if (controller.signal.aborted) break
        const result = await runOne(lib.id, controller.signal)
        setStats((prev) => ({ ...prev, [lib.id]: result }))
      }
    } catch (err) {
      if (err instanceof BenchAbortedError || err instanceof FlightAbortedError) setBenchError(err.message)
      else setBenchError(String(err))
    } finally {
      setBenchmarking(false)
    }
  }, [benchmarking, runOne])

  const def = audioLibraryById(state.library)

  return (
    <Layout style={{ flex: 1 }}>
      <Header style={{ background: token.colorBgContainer, height: 'auto', padding: token.paddingSM, lineHeight: 1.4 }}>
        <Title level={4} style={{ margin: 0 }}>
          Audio waveform library shootout
        </Title>
        <Paragraph type="secondary" style={{ margin: 0, fontSize: token.fontSizeSM }}>
          One recording, one playhead, one library at a time. Judging whether a two-day waveform can be drawn from
          precomputed peaks at all, what each library does with an externally-owned cursor, and what 575 contiguous
          regions cost.
        </Paragraph>
        <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
          <b>Decoded audio is not an option here.</b> 48 h of mono 16 kHz is ~11 GB as Float32 and ~860 MB as Opus, so
          precomputed peaks is the only thing that fits — which is what both of the named candidates are built around.
          The <b>session</b> control is also the clock control: at 300 s the media element is the truth, and past that
          it cannot be.
        </Text>
      </Header>

      <Content style={{ padding: token.paddingSM }}>
        <Space orientation="vertical" size={token.marginSM} style={{ width: '100%' }}>
          <AudioControlBar
            state={state}
            meta={meta}
            mode={mode}
            busy={benchmarking}
            onChange={onChange}
            onRunAll={onRunAll}
          />

          {error && <Alert type="error" showIcon title="Audio worker failed" description={error} />}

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
            <Flex align="center" gap={token.marginXS}>
              <Spin size="small" />
              <Text type="secondary">{stage ?? 'building…'}</Text>
            </Flex>
          )}

          <AudioTransport
            onElement={setMedia}
            audioUrl={MIC_URL}
            mode={mode}
            durationSec={bounds.t1}
            segmentSec={meta?.segmentSec ?? 300}
            disabled={!loaded}
            boundaries={boundaries}
          />

          <AudioPanel
            def={def}
            stats={stats[def.id] ?? null}
            benchmarking={benchmarking}
            onRunBenchmark={onRunBenchmark}
            adapter={{
              panelId: def.id,
              peaks,
              bounds,
              mode,
              media,
              annotations,
              showAnnotations: state.showAnnotations,
              showOverview: state.showOverview,
              width: WAVE_WIDTH,
              height: WAVE_HEIGHT,
            }}
          />

          <AudioScorecard stats={stats} />
        </Space>
      </Content>

      <Footer style={{ padding: token.paddingSM, textAlign: 'center' }}>
        <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
          Peaks tiled from one real 300 s mic segment across a synthetic multi-day session, on the time base the other
          two views share. Read the numbers from a production build.
        </Text>
      </Footer>
    </Layout>
  )
}
