import { Alert, Card, Space, Table, Tag, Typography, theme } from 'antd'
import type { TableProps } from 'antd'

import { JANK_THRESHOLD_MS, type FrameStats } from '../bench/frameMeter'
import { MAP_LIBRARIES } from '../maps/registry'

const { Text } = Typography

export interface MapBenchStats {
  flight: FrameStats | null
  playback: FrameStats | null
}

interface Row {
  key: string
  name: string
  version: string
  renderer: string
  colorGranularity: string
  animation: string
  basemap: string
  needsDecimation: boolean
  adapterLoc: number
  stats: MapBenchStats | null
}

export interface TrackScorecardProps {
  stats: Record<string, MapBenchStats | null>
}

const num = (v: number | undefined, digits = 1) => (v === undefined ? '—' : v.toFixed(digits))

export function TrackScorecard({ stats }: TrackScorecardProps) {
  const { token } = theme.useToken()

  const rows: Row[] = MAP_LIBRARIES.map((l) => ({
    key: l.id,
    name: l.name,
    version: l.version,
    renderer: l.capabilities.renderer,
    colorGranularity: l.capabilities.colorGranularity,
    animation: l.capabilities.animation,
    basemap: l.capabilities.basemap,
    needsDecimation: l.capabilities.needsDecimation,
    adapterLoc: l.adapterLoc,
    stats: stats[l.id] ?? null,
  }))

  const columns: TableProps<Row>['columns'] = [
    {
      title: 'Library',
      dataIndex: 'name',
      render: (name: string, row) => (
        <Space size={4}>
          <Text strong>{name}</Text>
          <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
            v{row.version}
          </Text>
        </Space>
      ),
    },
    {
      title: 'Camera p95',
      key: 'flightP95',
      align: 'right',
      sorter: (a, b) => (a.stats?.flight?.p95Ms ?? Infinity) - (b.stats?.flight?.p95Ms ?? Infinity),
      render: (_, row) => (
        <Text style={{ fontVariantNumeric: 'tabular-nums' }}>
          {row.stats?.flight ? `${num(row.stats.flight.p95Ms)} ms` : '—'}
        </Text>
      ),
    },
    {
      title: 'Camera jank',
      key: 'flightJank',
      align: 'right',
      sorter: (a, b) => (a.stats?.flight?.jankFrames ?? Infinity) - (b.stats?.flight?.jankFrames ?? Infinity),
      render: (_, row) => (
        <Text style={{ fontVariantNumeric: 'tabular-nums' }}>{row.stats?.flight?.jankFrames ?? '—'}</Text>
      ),
    },
    {
      title: 'Playback p95',
      key: 'playP95',
      align: 'right',
      sorter: (a, b) => (a.stats?.playback?.p95Ms ?? Infinity) - (b.stats?.playback?.p95Ms ?? Infinity),
      render: (_, row) => (
        <Text style={{ fontVariantNumeric: 'tabular-nums' }}>
          {row.stats?.playback ? `${num(row.stats.playback.p95Ms)} ms` : '—'}
        </Text>
      ),
    },
    {
      title: 'Colour',
      dataIndex: 'colorGranularity',
      render: (v: string) => <Tag color={v === 'per-vertex' ? 'green' : 'orange'}>{v}</Tag>,
    },
    {
      title: 'Basemap',
      dataIndex: 'basemap',
      render: (v: string) => (
        <Tag color={v === 'none' ? 'red' : v === 'raster' ? 'orange' : 'green'}>{v === 'none' ? 'none' : v}</Tag>
      ),
    },
    {
      title: 'Trail',
      dataIndex: 'animation',
      render: (v: string) => <Tag color={v === 'built-in' ? 'green' : 'default'}>{v}</Tag>,
    },
    {
      title: 'Full track',
      dataIndex: 'needsDecimation',
      render: (v: boolean) => (v ? <Tag color="red">needs decimation</Tag> : <Tag color="green">takes it raw</Tag>),
    },
    {
      title: 'Adapter LOC',
      dataIndex: 'adapterLoc',
      align: 'right',
      sorter: (a, b) => a.adapterLoc - b.adapterLoc,
      render: (v: number) => <Text style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</Text>,
    },
  ]

  return (
    <Card size="small" title="Scorecard" styles={{ body: { padding: token.paddingXS } }}>
      <Space orientation="vertical" size={token.marginXS} style={{ width: '100%' }}>
        <Alert
          type="info"
          showIcon
          title="What these numbers do and do not cover"
          description={`Two scripted runs per library, one panel at a time. Camera flight moves the view and measures tile loading, reprojection and re-stroking; playback holds the camera still and sweeps the playhead, which is purely the cost of moving one marker and its trail. Frames longer than ${JANK_THRESHOLD_MS} ms count as jank. Neither run touches each library's own gesture handling, because driving the camera programmatically bypasses it — a manual drag is the only check for that. Leaflet's numbers are on a pre-decimated buffer and are not comparable to the rest; that handicap is the finding, not a caveat. The flight's rotate leg is 1.2 s of its 6.6 s, and Leaflet and ECharts ignore bearing entirely — so for 18% of the camera run those two are rendering a still frame while the other three re-render a rotating map, which flatters their camera column. Pitch is never exercised at all. Read all of it from a production build with the tab visible.`}
        />
        <Table<Row> size="small" columns={columns} dataSource={rows} pagination={false} />
      </Space>
    </Card>
  )
}
