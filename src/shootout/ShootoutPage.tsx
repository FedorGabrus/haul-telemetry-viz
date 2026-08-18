import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Flex, Layout, Space, Spin, Typography, theme } from 'antd'

import { buildAnnotations } from '../data/annotations'
import { DEFAULT_DURATION_MS, DEFAULT_SEED } from '../data/session'
import { useDataWindow } from '../data/useDataWindow'
import type { TimeRange } from '../data/types'
import { activePanelStore, rangeStore } from '../sync/cursorStore'
import { LIBRARIES } from '../charts/registry'
import { runFlight } from '../bench/flightPath'
import type { FrameStats } from '../bench/frameMeter'
import { ControlBar, type ControlBarState } from './ControlBar'
import { PanelRow } from './PanelRow'
import { Scorecard } from './Scorecard'

const { Header, Content, Footer } = Layout
const { Title, Text, Paragraph } = Typography

/** Served by scripts/seed-data.mjs from the tracked seed CSV in data/. */
const SEED_CSV_URL = '/data/accel_log-21-49-44-000.csv'

const DEFAULT_STATE: ControlBarState = {
  rateHz: 9,
  durationMs: DEFAULT_DURATION_MS,
  windowMs: 3600_000,
  targetPoints: 2000,
  mode: 'minmax',
  latencyMs: 150,
  // Off by default: the panels are independent, which is how you would actually
  // look at them. Turn it on to compare how each library links its own three
  // stacked strips, and how much it costs to drive one from outside.
  syncEnabled: false,
  density: 50,
  visible: LIBRARIES.map((l) => l.id),
}

export function ShootoutPage() {
  const { token } = theme.useToken()
  const [state, setState] = useState<ControlBarState>(DEFAULT_STATE)
  const [stats, setStats] = useState<Record<string, FrameStats | null>>({})
  const [activePanel, setActivePanel] = useState<string | null>(null)
  const [benchmarking, setBenchmarking] = useState(false)
  const [benchError, setBenchError] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  // Memoised: a fresh object identity here would tear down the worker and
  // rebuild the entire multi-day buffer on every render.
  const spec = useMemo(
    () => ({ rateHz: state.rateHz, durationMs: state.durationMs, seed: DEFAULT_SEED }),
    [state.rateHz, state.durationMs],
  )

  const { meta, clockGaps, error, initialising, request } = useDataWindow({
    spec,
    targetPoints: state.targetPoints,
    mode: state.mode,
    latencyMs: state.latencyMs,
    seedCsvUrl: SEED_CSV_URL,
  })

  const bounds: TimeRange = meta?.range ?? { t0: 0, t1: 0 }

  /** Back to the start of the session at the current window span. Also the
   *  initial position — shared so the button and the first paint cannot drift
   *  apart, and because re-picking the same `window` preset does nothing: the
   *  effect below keys on the value *changing*. */
  const resetView = useCallback(() => {
    if (!meta) return
    const span = Math.min(state.windowMs, meta.range.t1 - meta.range.t0)
    request(meta.range.t0, meta.range.t0 + span)
  }, [meta, state.windowMs, request])

  // Position the initial window once the dataset is built.
  useEffect(() => {
    resetView()
  }, [resetView])

  const annotations = useMemo(() => {
    if (!meta) return []
    return buildAnnotations({ range: meta.range, density: state.density, clockGaps })
  }, [meta, state.density, clockGaps])

  const onChange = useCallback((patch: Partial<ControlBarState>) => {
    setState((prev) => ({ ...prev, ...patch }))
  }, [])

  const onRangeChange = useCallback(
    (t0: number, t1: number) => {
      request(t0, t1)
    },
    [request],
  )

  /** Benchmarks one panel with the others gated off, then restores. Always
   *  clears the gate, so a failed run cannot leave four panels frozen. */
  const runOne = useCallback(
    async (id: string) => {
      const start = rangeStore.get()
      if (!(start.t1 > start.t0) || !meta) return null

      activePanelStore.set(id)
      setActivePanel(id)

      const controller = new AbortController()
      abortRef.current = controller

      try {
        // Let the gate and the paused panels settle before measuring.
        await new Promise((resolve) => requestAnimationFrame(resolve))

        const result = await runFlight({
          start,
          bounds: meta.range,
          signal: controller.signal,
          onFrame: (range) => {
            request(range.t0, range.t1)
          },
        })
        setStats((prev) => ({ ...prev, [id]: result }))
        return result
      } catch (err) {
        setBenchError(err instanceof Error ? err.message : String(err))
        return null
      } finally {
        activePanelStore.set(null)
        setActivePanel(null)
        // Put the view back where it started so runs are comparable.
        request(start.t0, start.t1)
      }
    },
    [meta, request],
  )

  const onRunBenchmark = useCallback(
    async (id: string) => {
      setBenchmarking(true)
      setBenchError(null)
      try {
        await runOne(id)
      } finally {
        setBenchmarking(false)
      }
    },
    [runOne],
  )

  const onRunAll = useCallback(async () => {
    setBenchmarking(true)
    setBenchError(null)
    try {
      // Sequential, never concurrent: two libraries rendering at once would
      // measure contention rather than either of them.
      for (const lib of LIBRARIES) {
        if (!state.visible.includes(lib.id)) continue
        const result = await runOne(lib.id)
        // A stalled flight means the whole page lost its frame clock; carrying on
        // through the remaining libraries would just collect more nulls.
        if (result === null) break
      }
    } finally {
      setBenchmarking(false)
    }
  }, [runOne, state.visible])

  useEffect(() => () => abortRef.current?.abort(), [])

  const visibleLibraries = LIBRARIES.filter((l) => state.visible.includes(l.id))

  return (
    <Layout style={{ flex: 1 }}>
      <Header style={{ background: token.colorBgContainer, height: 'auto', padding: token.paddingSM, lineHeight: 1.4 }}>
        <Title level={4} style={{ margin: 0 }}>
          Accelerometer chart-library shootout
        </Title>
        <Paragraph type="secondary" style={{ margin: 0, fontSize: token.fontSizeSM }}>
          Same window, same pipeline, three stacked x/y/z strips per library. Judging zoom/pan smoothness
          while refetching, cursor sync across the strips, and how painful annotations are.
        </Paragraph>
        <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
          <b>Gestures:</b> drag or two-finger horizontal swipe to pan · pinch or ctrl+wheel to zoom ·
          a plain vertical scroll is left to the page.
        </Text>
      </Header>

      <Content style={{ padding: token.paddingSM }}>
        <Space orientation="vertical" size={token.marginSM} style={{ width: '100%' }}>
          <ControlBar
            state={state}
            meta={meta}
            busy={benchmarking}
            onChange={onChange}
            onReset={resetView}
            onRunAll={onRunAll}
          />

          {error && <Alert type="error" showIcon title="Data worker failed" description={error} />}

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
              <Text type="secondary">
                Building {(state.durationMs / 3600_000).toFixed(0)}h at {state.rateHz} Hz…
              </Text>
            </Flex>
          )}

          {visibleLibraries.map((def) => (
            <PanelRow
              key={def.id}
              def={def}
              live={activePanel === null || activePanel === def.id}
              annotations={annotations}
              bounds={bounds}
              syncEnabled={state.syncEnabled}
              stats={stats[def.id] ?? null}
              benchmarking={benchmarking}
              onRunBenchmark={onRunBenchmark}
              onRangeChange={onRangeChange}
            />
          ))}

          <Scorecard stats={stats} />
        </Space>
      </Content>

      <Footer style={{ padding: token.paddingSM, textAlign: 'center' }}>
        <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
          Synthetic multi-day trace seeded from a real logger session. Real sessions on disk are ~11
          minutes, which is already inside the display target — nothing would be downsampled and every
          library would look identical.
        </Text>
      </Footer>
    </Layout>
  )
}
