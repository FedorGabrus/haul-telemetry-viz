import { Alert, Button, Checkbox, Flex, Segmented, Select, Space, Tooltip, Typography, theme } from 'antd'
import { ReloadOutlined, ThunderboltOutlined } from '@ant-design/icons'

import { ANNOTATION_DENSITIES, type AnnotationDensity } from '../data/annotations'
import type { DatasetMeta, DecimationMode } from '../data/types'
import { LIBRARIES } from '../charts/registry'

const { Text } = Typography

/** Duration presets. The 100 Hz options exist to locate the point where a
 *  client-side buffer stops being viable — see the projected-bytes note. */
const DURATION_PRESETS = [
  { label: '2 h', ms: 2 * 3600_000 },
  { label: '6 h', ms: 6 * 3600_000 },
  { label: '24 h', ms: 24 * 3600_000 },
  { label: '48 h', ms: 48 * 3600_000 },
] as const

const WINDOW_PRESETS = [
  { label: '10 min', ms: 10 * 60_000 },
  { label: '1 h', ms: 3600_000 },
  { label: '6 h', ms: 6 * 3600_000 },
  { label: 'full', ms: Number.POSITIVE_INFINITY },
] as const

const LATENCIES = [0, 50, 150, 400] as const
const TARGET_POINTS = [1000, 2000, 4000] as const

export interface ControlBarState {
  rateHz: number
  durationMs: number
  windowMs: number
  targetPoints: number
  mode: DecimationMode
  latencyMs: number
  syncEnabled: boolean
  density: AnnotationDensity
  visible: string[]
}

export interface ControlBarProps {
  state: ControlBarState
  meta: DatasetMeta | null
  busy: boolean
  onChange: (patch: Partial<ControlBarState>) => void
  onReset: () => void
  onRunAll: () => void
}

/** Bytes the worker will hold for a given rate and duration, before allocating.
 *  Shown because "does a 2-day session even fit in a tab" is one of the
 *  questions this harness exists to answer. */
function projectedBytes(rateHz: number, durationMs: number): number {
  const samples = (durationMs / 1000) * rateHz
  const raw = samples * (8 + 4 * 3)
  return raw * (1 + 1 / 3) // plus the min/max pyramid
}

function formatBytes(bytes: number): string {
  if (bytes > 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  return `${Math.round(bytes / 1024 ** 2)} MB`
}

export function ControlBar({ state, meta, busy, onChange, onReset, onRunAll }: ControlBarProps) {
  const { token } = theme.useToken()
  const projected = projectedBytes(state.rateHz, state.durationMs)
  const risky = projected > 500 * 1024 ** 2

  const label = (text: string) => (
    <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
      {text}
    </Text>
  )

  return (
    <Flex vertical gap={token.marginXS}>
      <Flex gap={token.marginSM} wrap align="center">
        <Space size={4}>
          {label('rate')}
          <Segmented
            size="small"
            value={state.rateHz}
            onChange={(v) => onChange({ rateHz: v as number })}
            options={[
              { label: '9 Hz', value: 9 },
              { label: '100 Hz', value: 100 },
            ]}
          />
        </Space>

        <Space size={4}>
          {label('session')}
          <Select
            size="small"
            style={{ width: 88 }}
            value={state.durationMs}
            onChange={(v) => onChange({ durationMs: v })}
            options={DURATION_PRESETS.map((d) => ({ label: d.label, value: d.ms }))}
          />
        </Space>

        <Space size={4}>
          {label('window')}
          <Select
            size="small"
            style={{ width: 88 }}
            value={state.windowMs}
            onChange={(v) => onChange({ windowMs: v })}
            options={WINDOW_PRESETS.map((w) => ({ label: w.label, value: w.ms }))}
          />
        </Space>

        <Space size={4}>
          {label('points')}
          <Segmented
            size="small"
            value={state.targetPoints}
            onChange={(v) => onChange({ targetPoints: v as number })}
            options={TARGET_POINTS.map((p) => ({ label: `${p / 1000}k`, value: p }))}
          />
        </Space>

        <Space size={4}>
          <Tooltip title="How the final reduction to the target point count is done. min/max draws an envelope of each bucket's extremes; LTTB picks representative samples. Measured here, both return identical peaks at every zoom level — the min/max pyramid has already done the heavy reduction, so this last pass is never more than about 4:1, and LTTB keeps extremes at that ratio. The difference is the shape of the trace, not whether spikes survive.">
            {label('decimation')}
          </Tooltip>
          <Segmented
            size="small"
            value={state.mode}
            onChange={(v) => onChange({ mode: v as DecimationMode })}
            options={[
              { label: 'min/max', value: 'minmax' },
              { label: 'LTTB', value: 'lttb' },
            ]}
          />
        </Space>
      </Flex>

      <Flex gap={token.marginSM} wrap align="center">
        <Space size={4}>
          <Tooltip title="Simulated fetch latency. Without it there is no refetch to be smooth during, and every library scores identically.">
            {label('latency')}
          </Tooltip>
          <Segmented
            size="small"
            value={state.latencyMs}
            onChange={(v) => onChange({ latencyMs: v as number })}
            options={LATENCIES.map((l) => ({ label: `${l}ms`, value: l }))}
          />
        </Space>

        <Space size={4}>
          <Tooltip title="Anchor count. Bands are the segments between consecutive anchors, so 576 anchors means 575 contiguous bands tiling the timeline — the case that actually hurts declarative annotation APIs.">
            {label('annotations')}
          </Tooltip>
          <Segmented
            size="small"
            value={state.density}
            onChange={(v) => onChange({ density: v as AnnotationDensity })}
            options={ANNOTATION_DENSITIES.map((d) => ({ label: String(d), value: d }))}
          />
        </Space>

        <Tooltip title="Off by default — each panel is independent. Turn it on to link every chart on the page to one shared cursor, which is how the libraries' own sync stories get compared.">
          <Checkbox
            checked={state.syncEnabled}
            onChange={(e) => onChange({ syncEnabled: e.target.checked })}
          >
            <Text style={{ fontSize: token.fontSizeSM }}>link cursors</Text>
          </Checkbox>
        </Tooltip>

        <Checkbox.Group
          value={state.visible}
          onChange={(v) => onChange({ visible: v as string[] })}
          options={LIBRARIES.map((l) => ({ label: l.name, value: l.id }))}
        />

        <Tooltip title="Back to the start of the session at the current window span. Re-picking the same window preset will not do this — that control only fires when its value changes.">
          <Button size="small" icon={<ReloadOutlined />} disabled={!meta} onClick={onReset}>
            Reset view
          </Button>
        </Tooltip>

        <Button size="small" type="primary" icon={<ThunderboltOutlined />} loading={busy} onClick={onRunAll}>
          Benchmark all
        </Button>
      </Flex>

      <Flex gap={token.marginSM} wrap align="center">
        <Text type="secondary" style={{ fontSize: token.fontSizeSM, fontVariantNumeric: 'tabular-nums' }}>
          projected {formatBytes(projected)}
          {meta &&
            ` · built ${meta.sampleCount.toLocaleString()} samples in ${meta.buildMs.toFixed(0)}ms · ${meta.pyramidLevels} pyramid levels · ${formatBytes(meta.bytes)} held`}
          {meta && !meta.seededFromRealTrace && ' · synthetic texture (no data/ found)'}
        </Text>
      </Flex>

      {risky && (
        <Alert
          type="warning"
          showIcon
          banner
          title={`${formatBytes(projected)} of typed arrays is beyond what a browser tab will hold comfortably. This is the finding, not a bug: at 100 Hz over multiple days the pyramid has to be built server-side.`}
        />
      )}
    </Flex>
  )
}
