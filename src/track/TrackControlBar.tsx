import { Button, Flex, Segmented, Select, Space, Tooltip, Typography, theme } from 'antd'
import { AimOutlined, EnvironmentOutlined, PushpinOutlined, ThunderboltOutlined } from '@ant-design/icons'

import { BASEMAPS, type BasemapId } from '../maps/basemaps'
import { COLOR_BY_LABEL, type ColorBy } from '../maps/palette'
import { MAP_LIBRARIES } from '../maps/registry'
import type { GradientMode } from '../maps/types'
import type { TrackLod } from '../data/useTrackData'
import type { TrackMeta } from '../data/worker/trackProtocol'

const { Text } = Typography

const DURATION_PRESETS = [
  { label: '5 min', ms: 5 * 60_000 },
  { label: '2 h', ms: 2 * 3600_000 },
  { label: '24 h', ms: 24 * 3600_000 },
  { label: '48 h', ms: 48 * 3600_000 },
] as const

const RATES = [1, 5, 10] as const
const GRADIENT_STOPS = [64, 256, 1024, 8192] as const
const CHUNK_SIZES = [8, 32, 128] as const
const GAP_THRESHOLDS = [
  { label: '5 s', ms: 5_000 },
  { label: '30 s', ms: 30_000 },
  { label: '5 min', ms: 300_000 },
] as const

export interface TrackControlState {
  library: string
  rateHz: number
  durationMs: number
  maxGapMs: number
  lod: TrackLod
  basemap: BasemapId
  colorBy: ColorBy
  trailSeconds: number
  /** Keep the camera centred on the device as the playhead advances. */
  follow: boolean
  interleaved: boolean
  aggregation: 'none' | 'heatmap' | 'hexagon'
  gradientMode: GradientMode
  gradientStops: number
  chunkSize: number
}

export interface TrackControlBarProps {
  state: TrackControlState
  meta: TrackMeta | null
  busy: boolean
  onChange: (patch: Partial<TrackControlState>) => void
  onFit: () => void
  onCentre: () => void
  onRunAll: () => void
}

export function TrackControlBar({ state, meta, busy, onChange, onFit, onCentre, onRunAll }: TrackControlBarProps) {
  const { token } = theme.useToken()
  const label = (text: string) => (
    <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
      {text}
    </Text>
  )

  const isMaplibre = state.library === 'maplibre'
  const isDeck = state.library === 'deckgl'

  return (
    <Flex vertical gap={token.marginXS}>
      <Flex gap={token.marginSM} wrap align="center">
        <Segmented
          size="small"
          value={state.library}
          onChange={(v) => onChange({ library: v as string })}
          options={MAP_LIBRARIES.map((l) => ({ label: l.name, value: l.id }))}
        />

        <Button size="small" icon={<AimOutlined />} onClick={onFit}>
          Fit track
        </Button>

        <Tooltip title="Put the marker in the middle of the panel without changing zoom. At a two-day fit the device is a dot somewhere in a mesh of laps; this is how you find it.">
          <Button size="small" icon={<EnvironmentOutlined />} onClick={onCentre}>
            Centre on device
          </Button>
        </Tooltip>

        <Tooltip title="Hold the camera on the device while the playhead runs. Off by default: the shared camera is what makes switching libraries a direct A/B, and moving it on its own changes what the page is comparing. Any pan, drag or wheel over the map turns it back off.">
          <Button
            size="small"
            type={state.follow ? 'primary' : 'default'}
            icon={<PushpinOutlined />}
            onClick={() => onChange({ follow: !state.follow })}
          >
            Follow
          </Button>
        </Tooltip>

        <Tooltip title="Nothing to do with playback. Mounts each library in turn and drives it through a scripted 6.6 s camera flight and a 4 s playhead sweep, recording frame times into the scorecard below. Takes about 75 s and moves the camera on its own while it runs.">
          <Button size="small" icon={<ThunderboltOutlined />} loading={busy} disabled={busy} onClick={onRunAll}>
            Benchmark all
          </Button>
        </Tooltip>
      </Flex>

      <Flex gap={token.marginSM} wrap align="center">
        <Space size={4}>
          {label('rate')}
          <Segmented
            size="small"
            value={state.rateHz}
            onChange={(v) => onChange({ rateHz: v as number })}
            options={RATES.map((r) => ({ label: `${r} Hz`, value: r }))}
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
          <Tooltip title="A time gap longer than this starts a new path. It matters more than it looks: drawn as one line, every receiver dropout becomes a straight teleport across the site. Set it to 5 minutes and the synthetic dropouts stop splitting.">
            {label('gap')}
          </Tooltip>
          <Select
            size="small"
            style={{ width: 80 }}
            value={state.maxGapMs}
            onChange={(v) => onChange({ maxGapMs: v })}
            options={GAP_THRESHOLDS.map((g) => ({ label: g.label, value: g.ms }))}
          />
        </Space>

        <Space size={4}>
          <Tooltip title="full hands every library the whole track — the honest stress test. simplified is Douglas-Peucker with speed extrema preserved, which is the production answer. Leaflet ignores this and always gets a pre-reduced buffer; it reprojects every vertex on every zoom, so the full track is not slow for it, it is unusable.">
            {label('LOD')}
          </Tooltip>
          <Segmented
            size="small"
            value={state.lod}
            onChange={(v) => onChange({ lod: v as TrackLod })}
            options={[
              { label: 'full', value: 'full' },
              { label: 'simplified', value: 'simplified' },
            ]}
          />
        </Space>

        <Space size={4}>
          {label('basemap')}
          <Segmented
            size="small"
            value={state.basemap}
            onChange={(v) => onChange({ basemap: v as BasemapId })}
            options={BASEMAPS.map((b) => ({ label: b.name, value: b.id }))}
          />
        </Space>

        <Space size={4}>
          {label('colour by')}
          <Select
            size="small"
            style={{ width: 110 }}
            value={state.colorBy}
            onChange={(v) => onChange({ colorBy: v })}
            options={(Object.keys(COLOR_BY_LABEL) as ColorBy[]).map((c) => ({
              label: COLOR_BY_LABEL[c],
              value: c,
            }))}
          />
        </Space>
      </Flex>

      {(isMaplibre || isDeck) && (
        <Flex gap={token.marginSM} wrap align="center">
          {isDeck && (
            <>
              <Space size={4}>
                <Tooltip title="Interleaved renders deck.gl into MapLibre's own GL context, so the track can sit under the basemap's labels. Overlaid draws it in a separate canvas on top. It is the only real difference between the two modes.">
                  {label('deck mode')}
                </Tooltip>
                <Segmented
                  size="small"
                  value={state.interleaved ? 'interleaved' : 'overlaid'}
                  onChange={(v) => onChange({ interleaved: v === 'interleaved' })}
                  options={[
                    { label: 'overlaid', value: 'overlaid' },
                    { label: 'interleaved', value: 'interleaved' },
                  ]}
                />
              </Space>
              <Space size={4}>
                <Tooltip title="Two days of laps re-drive the same road, so a plain path just paints over itself. Dwell time is the question a path cannot answer.">
                  {label('aggregation')}
                </Tooltip>
                <Segmented
                  size="small"
                  value={state.aggregation}
                  onChange={(v) => onChange({ aggregation: v as 'none' | 'heatmap' | 'hexagon' })}
                  options={[
                    { label: 'path', value: 'none' },
                    { label: 'heatmap', value: 'heatmap' },
                    { label: 'hexagon', value: 'hexagon' },
                  ]}
                />
              </Space>
            </>
          )}

          {isMaplibre && (
            <>
              <Space size={4}>
                <Tooltip title="interpolate and step are both line-gradient; chunked is ordinary data-driven line-color over short LineStrings. MapLibre bakes a gradient into a 256-texel texture and only widens it for step expressions, so past 256 stops an interpolate gradient is paying for resolution it cannot show.">
                  {label('colour mode')}
                </Tooltip>
                <Segmented
                  size="small"
                  value={state.gradientMode}
                  onChange={(v) => onChange({ gradientMode: v as GradientMode })}
                  options={[
                    { label: 'gradient (interpolate)', value: 'interpolate' },
                    { label: 'gradient (step)', value: 'step' },
                    { label: 'chunked line-color', value: 'chunked' },
                  ]}
                />
              </Space>

              {state.gradientMode === 'chunked' ? (
                <Space size={4}>
                  <Tooltip title="Vertices per constant-colour LineString. Smaller means finer colour and more features.">
                    {label('chunk')}
                  </Tooltip>
                  <Segmented
                    size="small"
                    value={state.chunkSize}
                    onChange={(v) => onChange({ chunkSize: v as number })}
                    options={CHUNK_SIZES.map((c) => ({ label: String(c), value: c }))}
                  />
                </Space>
              ) : (
                <Space size={4}>
                  {label('stops')}
                  <Segmented
                    size="small"
                    value={state.gradientStops}
                    onChange={(v) => onChange({ gradientStops: v as number })}
                    options={GRADIENT_STOPS.map((s) => ({ label: String(s), value: s }))}
                  />
                </Space>
              )}
            </>
          )}
        </Flex>
      )}

      {meta && (
        <Text type="secondary" style={{ fontSize: token.fontSizeSM, fontVariantNumeric: 'tabular-nums' }}>
          {meta.fixCount.toLocaleString()} fixes · {meta.segmentCount} paths from {meta.dropoutCount} dropouts ·
          simplified {meta.simplifiedCount.toLocaleString()} · leaflet {meta.leafletCount.toLocaleString()} ·{' '}
          {Math.round(meta.spanMetres.x)}×{Math.round(meta.spanMetres.y)} m · {Math.round(meta.bytes / 1024 ** 2)} MB ·
          built in {meta.buildMs.toFixed(0)} ms
          {meta.parse
            ? ` · parsed ${meta.parse.fixes} real fixes (${meta.parse.carriedCourse} with no course field, ${meta.parse.badChecksum} bad checksums)`
            : ' · no session on disk, synthetic road'}
        </Text>
      )}
    </Flex>
  )
}
