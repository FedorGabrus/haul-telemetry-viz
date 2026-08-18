import { Alert, Card, Space, Table, Tag, Typography, theme } from 'antd'
import type { TableProps } from 'antd'

import { LIBRARIES } from '../charts/registry'
import { JANK_THRESHOLD_MS, type FrameStats } from '../bench/frameMeter'

const { Text } = Typography

interface Row {
  key: string
  name: string
  version: string
  cursorSync: string
  annotations: string
  overviewZoom: boolean
  canAvoidMultiInstance: boolean
  adapterLoc: number
  stats: FrameStats | null
}

export interface ScorecardProps {
  stats: Record<string, FrameStats | null>
}

const num = (v: number | undefined, digits = 1) =>
  v === undefined ? '—' : v.toFixed(digits)

export function Scorecard({ stats }: ScorecardProps) {
  const { token } = theme.useToken()

  const rows: Row[] = LIBRARIES.map((l) => ({
    key: l.id,
    name: l.name,
    version: l.version,
    cursorSync: l.capabilities.cursorSync,
    annotations: l.capabilities.annotations,
    overviewZoom: l.capabilities.overviewZoom,
    canAvoidMultiInstance: l.capabilities.canAvoidMultiInstance,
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
      title: 'p95 frame',
      key: 'p95',
      align: 'right',
      sorter: (a, b) => (a.stats?.p95Ms ?? Infinity) - (b.stats?.p95Ms ?? Infinity),
      render: (_, row) => (
        <Text style={{ fontVariantNumeric: 'tabular-nums' }}>{num(row.stats?.p95Ms)} ms</Text>
      ),
    },
    {
      title: 'max frame',
      key: 'max',
      align: 'right',
      render: (_, row) => (
        <Text style={{ fontVariantNumeric: 'tabular-nums' }}>{num(row.stats?.maxMs, 0)} ms</Text>
      ),
    },
    {
      title: `jank (>${JANK_THRESHOLD_MS}ms)`,
      key: 'jank',
      align: 'right',
      render: (_, row) =>
        row.stats ? (
          <Tag color={row.stats.jankFrames === 0 ? 'green' : row.stats.jankFrames < 5 ? 'orange' : 'red'}>
            {row.stats.jankFrames}
          </Tag>
        ) : (
          <Text type="secondary">—</Text>
        ),
    },
    {
      title: 'frames',
      key: 'frames',
      align: 'right',
      render: (_, row) => (
        <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>
          {row.stats?.frames ?? '—'}
        </Text>
      ),
    },
    {
      title: 'cursor sync',
      dataIndex: 'cursorSync',
      render: (v: string) => (
        <Tag color={v === 'native' ? 'green' : v === 'manual' ? 'orange' : 'red'}>{v}</Tag>
      ),
    },
    {
      title: 'annotations',
      dataIndex: 'annotations',
      render: (v: string) => (
        <Tag color={v === 'declarative' ? 'green' : v === 'plugin' ? 'blue' : 'orange'}>{v}</Tag>
      ),
    },
    {
      title: 'adapter LOC',
      dataIndex: 'adapterLoc',
      align: 'right',
      sorter: (a, b) => a.adapterLoc - b.adapterLoc,
      render: (v: number) => <Text style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</Text>,
    },
    {
      title: 'sidesteps sync',
      dataIndex: 'canAvoidMultiInstance',
      render: (v: boolean) => (v ? <Tag color="purple">yes</Tag> : <Text type="secondary">no</Text>),
    },
  ]

  return (
    <Card size="small" title="Scorecard">
      <Space orientation="vertical" size={token.marginSM} style={{ width: '100%' }}>
        <Alert
          type="info"
          showIcon
          title="What these numbers do and do not cover"
          description={
            <Space orientation="vertical" size={2}>
              <Text style={{ fontSize: token.fontSizeSM }}>
                <b>Query coalescing is a harness policy, not a library property.</b> At most one worker
                query is in flight; further requests collapse into a single pending slot. Identical for
                every library, so these numbers compare renderers rather than accidental queue depth.
              </Text>
              <Text style={{ fontSize: token.fontSizeSM }}>
                <b>The flight measures the render + refetch path, not native interaction handling.</b>{' '}
                Driving the range programmatically bypasses parts of each library's own pan/zoom code. Do
                a manual drag pass per panel and judge that separately.
              </Text>
              <Text style={{ fontSize: token.fontSizeSM }}>
                <b>Read <i>frames</i> alongside p95 — they are not independent.</b> The flight is bounded
                in time, not in frames, so a slow panel simply produces fewer samples. A low frame count
                is itself a result, and it means that row's p95 describes a sparser trajectory than a fast
                row's. Compare the two columns together rather than ranking on p95 alone.
              </Text>
              <Text style={{ fontSize: token.fontSizeSM }}>
                <b>Read the real numbers from a production build.</b> In dev, StrictMode double-invokes
                effects and Vite serves unminified modules. Use <code>npm run build &amp;&amp; npm run preview</code>.
                The tab must also be visible — browsers stop delivering animation frames to hidden tabs.
              </Text>
            </Space>
          }
        />
        <Table<Row> size="small" columns={columns} dataSource={rows} pagination={false} />
      </Space>
    </Card>
  )
}
