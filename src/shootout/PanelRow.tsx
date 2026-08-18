import { Suspense, useEffect, useRef } from 'react'
import { Button, Card, Flex, Skeleton, Space, Tag, Tooltip, Typography, theme } from 'antd'
import { ThunderboltOutlined } from '@ant-design/icons'

import { useStore } from '../lib/store'
import { staleStore } from '../sync/cursorStore'
import { windowStore } from '../data/useDataWindow'
import { CHART_WIDTH, STALE_OPACITY, STRIP_HEIGHT } from '../charts/palette'
import type { LibraryPanelDef } from '../charts/types'
import type { Annotation, TimeRange } from '../data/types'
import type { FrameStats } from '../bench/frameMeter'

const { Text } = Typography

export interface PanelRowProps {
  def: LibraryPanelDef
  /** False while another panel is being benchmarked: this panel keeps its last
   *  frame and stops re-rendering, so it cannot contaminate the measurement. */
  live: boolean
  annotations: Annotation[]
  bounds: TimeRange
  syncEnabled: boolean
  stats: FrameStats | null
  benchmarking: boolean
  onRunBenchmark: (id: string) => void
  onRangeChange: (t0: number, t1: number) => void
}

function CapabilityTags({ def }: { def: LibraryPanelDef }) {
  const { capabilities: c } = def
  return (
    <Space size={4} wrap>
      <Tag color={c.cursorSync === 'native' ? 'green' : c.cursorSync === 'manual' ? 'orange' : 'red'}>
        sync: {c.cursorSync}
      </Tag>
      <Tag
        color={
          c.annotations === 'declarative' ? 'green' : c.annotations === 'plugin' ? 'blue' : 'orange'
        }
      >
        annotations: {c.annotations}
      </Tag>
      {c.overviewZoom && <Tag>overview zoom</Tag>}
      {c.canAvoidMultiInstance && (
        <Tooltip title="Could hold all three axes in one instance and avoid cross-instance cursor sync altogether. Recorded so sidestepping the problem does not read as solving it.">
          <Tag color="purple">can avoid multi-instance</Tag>
        </Tooltip>
      )}
      <Tag>{def.adapterLoc} LOC</Tag>
    </Space>
  )
}

export function PanelRow({
  def,
  live,
  annotations,
  bounds,
  syncEnabled,
  stats,
  benchmarking,
  onRunBenchmark,
  onRangeChange,
}: PanelRowProps) {
  const { token } = theme.useToken()
  const win = useStore(windowStore, live)
  const wrapRef = useRef<HTMLDivElement>(null)

  // Staleness is a CSS opacity on this wrapper, not something any adapter does.
  // Routing it through each library's own API would charge each of them a
  // redraw — and an unequal one — for a purely cosmetic cue.
  useEffect(() => {
    const apply = () => {
      const node = wrapRef.current
      if (node) node.style.opacity = staleStore.get() ? String(STALE_OPACITY) : '1'
    }
    apply()
    return staleStore.subscribe(apply)
  }, [])

  const { Component } = def

  return (
    <Card
      size="small"
      title={
        <Flex align="center" gap={token.marginSM} wrap>
          <Text strong>{def.name}</Text>
          <Text type="secondary" style={{ fontSize: token.fontSizeSM, fontWeight: 400 }}>
            v{def.version}
          </Text>
          <CapabilityTags def={def} />
        </Flex>
      }
      extra={
        <Space>
          {stats && (
            <Text
              type="secondary"
              style={{ fontSize: token.fontSizeSM, fontVariantNumeric: 'tabular-nums' }}
            >
              p95 {stats.p95Ms.toFixed(1)}ms · max {stats.maxMs.toFixed(0)}ms · jank {stats.jankFrames}
            </Text>
          )}
          <Button
            size="small"
            icon={<ThunderboltOutlined />}
            loading={benchmarking && live}
            disabled={benchmarking}
            onClick={() => onRunBenchmark(def.id)}
          >
            Benchmark
          </Button>
        </Space>
      }
      styles={{ body: { padding: token.paddingXS, overflowX: 'auto' } }}
    >
      <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
        {def.notes}
      </Text>
      <div ref={wrapRef} style={{ width: CHART_WIDTH, marginTop: token.marginXS }}>
        {/* Nothing renders until the first window lands. An empty series is not
            part of the comparison, and several of these libraries throw on
            zero-length data while computing axis ticks. */}
        {win === null ? (
          <Skeleton.Node active style={{ width: CHART_WIDTH, height: STRIP_HEIGHT * 3 }} />
        ) : (
          // Plotly's panel is code-split, so it arrives a beat after the others.
          <Suspense
            fallback={<Skeleton.Node active style={{ width: CHART_WIDTH, height: STRIP_HEIGHT * 3 }} />}
          >
            <Component
              panelId={def.id}
              window={win}
              bounds={bounds}
              annotations={annotations}
              syncEnabled={syncEnabled}
              width={CHART_WIDTH}
              stripHeight={STRIP_HEIGHT}
              onRangeChange={onRangeChange}
            />
          </Suspense>
        )}
      </div>
    </Card>
  )
}
