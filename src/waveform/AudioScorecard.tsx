import { Alert, Card, Space, Table, Tag, Typography, theme } from 'antd'
import type { TableProps } from 'antd'

import { JANK_THRESHOLD_MS, type FrameStats } from '../bench/frameMeter'
import { AUDIO_LIBRARIES } from '../audio/registry'

const { Text } = Typography

export interface AudioBenchStats {
  flight: FrameStats | null
  playback: FrameStats | null
}

interface Row {
  key: string
  name: string
  version: string
  licence: string
  peaksIntake: string
  playheadSeam: string
  regions: string
  overview: boolean
  adapterLoc: number
  stats: AudioBenchStats | null
}

export interface AudioScorecardProps {
  stats: Record<string, AudioBenchStats | null>
}

const num = (v: number | undefined, digits = 1) => (v === undefined ? '—' : v.toFixed(digits))

export function AudioScorecard({ stats }: AudioScorecardProps) {
  const { token } = theme.useToken()

  const rows: Row[] = AUDIO_LIBRARIES.map((l) => ({
    key: l.id,
    name: l.name,
    version: l.version,
    licence: l.licence,
    peaksIntake: l.capabilities.peaksIntake,
    playheadSeam: l.capabilities.playheadSeam,
    regions: l.capabilities.regions,
    overview: l.capabilities.overview,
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
          {row.version !== '—' && (
            <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
              v{row.version}
            </Text>
          )}
        </Space>
      ),
    },
    {
      title: 'Zoom p95',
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
      title: 'Zoom jank',
      key: 'flightJank',
      align: 'right',
      sorter: (a, b) => (a.stats?.flight?.jankFrames ?? Infinity) - (b.stats?.flight?.jankFrames ?? Infinity),
      render: (_, row) => (
        <Text style={{ fontVariantNumeric: 'tabular-nums' }}>{row.stats?.flight?.jankFrames ?? '—'}</Text>
      ),
    },
    {
      title: 'Playhead p95',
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
      title: 'Peaks format',
      dataIndex: 'peaksIntake',
      render: (v: string) => <Tag color={v === 'minmax-pairs' ? 'green' : v === 'channel-samples' ? 'orange' : 'blue'}>{v}</Tag>,
    },
    {
      title: 'Playhead seam',
      dataIndex: 'playheadSeam',
      render: (v: string) => (
        <Tag color={v === 'player-adapter' ? 'green' : v === 'owns-it' ? 'blue' : 'orange'}>{v}</Tag>
      ),
    },
    {
      title: 'Regions',
      dataIndex: 'regions',
      render: (v: string) => <Tag color={v === 'native' ? 'green' : v === 'plugin' ? 'orange' : 'default'}>{v}</Tag>,
    },
    {
      title: 'Overview',
      dataIndex: 'overview',
      render: (v: boolean) => (v ? <Tag color="green">built-in</Tag> : <Tag color="red">none</Tag>),
    },
    {
      title: 'Licence',
      dataIndex: 'licence',
      render: (v: string) => <Tag color={v === 'LGPL-3.0' ? 'red' : v === 'n/a' ? 'default' : 'green'}>{v}</Tag>,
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
          title="Four rows, four different relationships to one playhead — read the columns knowing that"
          description={`Two scripted runs per library, one panel at a time. The zoom flight moves the window and measures re-slicing and redraw; the playhead sweep holds the window still, so it is purely the cost of moving one cursor. Frames longer than ${JANK_THRESHOLD_MS} ms count as jank. The comparison is not like-for-like in three specific ways. First, the playhead: peaks.js gets a documented PlayerAdapter, wavesurfer has to be constructed with no media element at all and pushed with setTime, and uPlot and the canvas panel own their cursor outright because they never had a media element to disagree with — so the playhead column is measuring four different mechanisms, not one. Second, the zoom floor is global: peaks.js throws rather than clamps when asked to zoom past its generated resolution, so every panel is held to the same one-column-per-pixel limit, which flatters nobody but hides that two of them would happily go further. Third, neither scripted run touches each library's own gesture handling, because the harness owns zoom and pan — a manual drag is the only check for that. Read all of it from a production build with the tab focused and visible.`}
        />
        <Table<Row> size="small" columns={columns} dataSource={rows} pagination={false} scroll={{ x: true }} />
      </Space>
    </Card>
  )
}
