import { Alert, Button, Flex, Segmented, Select, Space, Switch, Tooltip, Typography, theme } from 'antd'
import { ThunderboltOutlined } from '@ant-design/icons'

import { ANNOTATION_DENSITIES, type AnnotationDensity } from '../data/annotations'
import { PEAK_RESOLUTIONS, type PeakResolution } from '../data/worker/audioProtocol'
import type { AudioMeta } from '../data/worker/audioProtocol'
import { AUDIO_LIBRARIES } from '../audio/registry'
import { SESSION_PRESETS } from '../audio/presets'
import type { AudioMode } from '../audio/types'

const { Text } = Typography

export interface AudioControlState {
  library: string
  durationMs: number
  resolution: PeakResolution
  density: AnnotationDensity
  showAnnotations: boolean
  showOverview: boolean
}

export interface AudioControlBarProps {
  state: AudioControlState
  meta: AudioMeta | null
  mode: AudioMode
  busy: boolean
  onChange: (patch: Partial<AudioControlState>) => void
  onRunAll: () => void
}

export function AudioControlBar({ state, meta, mode, busy, onChange, onRunAll }: AudioControlBarProps) {
  const { token } = theme.useToken()
  const label = (text: string) => (
    <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
      {text}
    </Text>
  )

  return (
    <Flex vertical gap={token.marginXS}>
      <Flex gap={token.marginSM} wrap align="center">
        <Segmented
          size="small"
          value={state.library}
          onChange={(v) => onChange({ library: v as string })}
          options={AUDIO_LIBRARIES.map((l) => ({ label: l.name, value: l.id }))}
        />

        <Tooltip title="Mounts each library in turn and drives it through a scripted zoom/pan flight and a playhead sweep, recording frame times into the scorecard. It moves the view on its own while it runs.">
          <Button size="small" icon={<ThunderboltOutlined />} loading={busy} disabled={busy} onClick={onRunAll}>
            Benchmark all
          </Button>
        </Tooltip>
      </Flex>

      <Flex gap={token.marginSM} wrap align="center">
        <Space size={4}>
          <Tooltip title="300 s is the real mic segment on disk, and the only setting where a media element can describe the whole session — so it is the one that tests the media-element backend. The longer settings tile those peaks and drive the cursor from the store instead, because currentTime cannot leave the first 300 s.">
            {label('session')}
          </Tooltip>
          <Select
            size="small"
            style={{ width: 118 }}
            value={state.durationMs}
            onChange={(v) => onChange({ durationMs: v })}
            options={SESSION_PRESETS.map((p) => ({ label: p.label, value: p.ms }))}
          />
        </Space>

        <Space size={4}>
          <Tooltip title="Columns of min/max peaks per second of audio. This is the ladder the whole shootout climbs: at 100/s a 48 h session is 17.3 M columns and 69 MB, which is where the libraries that hold one fixed resolution should separate from the two that re-slice per frame.">
            {label('peaks')}
          </Tooltip>
          <Segmented
            size="small"
            value={state.resolution}
            onChange={(v) => onChange({ resolution: v as PeakResolution })}
            options={PEAK_RESOLUTIONS.map((r) => ({ label: `${r}/s`, value: r }))}
          />
        </Space>

        <Space size={4}>
          <Tooltip title="Mic segment boundaries drawn as regions. 576 anchors means 575 contiguous bands — the case that hurt declarative annotation APIs on the chart page, and the case a real session actually is, since mic coverage is gapless.">
            {label('regions')}
          </Tooltip>
          <Segmented
            size="small"
            value={state.density}
            onChange={(v) => onChange({ density: v as AnnotationDensity })}
            options={ANNOTATION_DENSITIES.map((d) => ({ label: String(d), value: d }))}
          />
          <Switch
            size="small"
            checked={state.showAnnotations}
            onChange={(showAnnotations) => onChange({ showAnnotations })}
          />
        </Space>

        <Space size={4}>
          <Tooltip title="A whole-session strip above the zoomable waveform. peaks.js and wavesurfer both ship one; uPlot has none and the canvas panel hand-draws it.">
            {label('overview')}
          </Tooltip>
          <Switch size="small" checked={state.showOverview} onChange={(showOverview) => onChange({ showOverview })} />
        </Space>

        <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
          clock: <b>{mode === 'media' ? 'media element' : 'store'}</b>
        </Text>
      </Flex>

      {meta && !meta.seededFromRealAudio && (
        <Alert
          type="warning"
          showIcon
          title="Not using the real recording"
          description={`The mic segment could not be decoded, so these peaks are synthetic: ${meta.fallbackReason}. The page works, but nothing here is measuring a real waveform. Opus-in-Ogg decodes in Chrome and Firefox; Safari is the usual cause.`}
        />
      )}

      {meta && (
        <Text type="secondary" style={{ fontSize: token.fontSizeSM, fontVariantNumeric: 'tabular-nums' }}>
          {meta.columns.toLocaleString()} columns · {meta.secondsPerColumn < 1
            ? `${(meta.secondsPerColumn * 1000).toFixed(0)} ms`
            : `${meta.secondsPerColumn.toFixed(1)} s`}{' '}
          per column · {(meta.bytes / 1024 ** 2).toFixed(1)} MB · built in {meta.buildMs.toFixed(0)} ms ·{' '}
          {meta.seededFromRealAudio
            ? `seeded from ${meta.segmentSec.toFixed(1)} s of real audio at ${meta.sampleRate / 1000} kHz`
            : 'synthetic texture'}{' '}
          · ×{meta.normalisedBy.toFixed(1)} display gain{meta.dutyCycle ? ' · haul duty cycle applied' : ' · untouched'}
        </Text>
      )}
    </Flex>
  )
}
