import { Suspense } from 'react'
import { Button, Card, Flex, Skeleton, Space, Tag, Typography, theme } from 'antd'
import { ThunderboltOutlined } from '@ant-design/icons'

import type { FrameStats } from '../bench/frameMeter'
import { MAP_HEIGHT, MAP_WIDTH } from '../maps/palette'
import type { MapAdapterProps, MapLibraryDef } from '../maps/types'
import { PlayheadReadout } from './PlayheadReadout'

const { Text } = Typography

function CapabilityTags({ def }: { def: MapLibraryDef }) {
  const c = def.capabilities
  return (
    <>
      <Tag color={c.renderer === 'webgl' ? 'blue' : 'default'}>{c.renderer}</Tag>
      <Tag color={c.colorGranularity === 'per-vertex' ? 'green' : 'orange'}>{c.colorGranularity}</Tag>
      <Tag color={c.animation === 'built-in' ? 'green' : 'default'}>{c.animation} trail</Tag>
      <Tag color={c.basemap === 'none' ? 'red' : c.basemap === 'raster' ? 'orange' : 'green'}>
        {c.basemap === 'none' ? 'no basemap' : c.basemap}
      </Tag>
      {c.needsDecimation && <Tag color="red">needs decimation</Tag>}
      {c.aggregation && <Tag color="blue">aggregation</Tag>}
    </>
  )
}

export interface MapPanelProps {
  def: MapLibraryDef
  adapter: MapAdapterProps
  stats: { flight: FrameStats | null; playback: FrameStats | null } | null
  benchmarking: boolean
  onRunBenchmark: (id: string) => void
  /** Fired on real pointer or wheel input over the map. */
  onUserGesture: () => void
}

export function MapPanel({ def, adapter, stats, benchmarking, onRunBenchmark, onUserGesture }: MapPanelProps) {
  const { token } = theme.useToken()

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
          {stats?.flight && (
            <Text type="secondary" style={{ fontSize: token.fontSizeSM, fontVariantNumeric: 'tabular-nums' }}>
              flight p95 {stats.flight.p95Ms.toFixed(1)}ms · jank {stats.flight.jankFrames}
            </Text>
          )}
          <Button
            size="small"
            icon={<ThunderboltOutlined />}
            loading={benchmarking}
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
      {/*
        Follow mode is disengaged by *input*, not by a camera change.
        Distinguishing "the user panned" from "a panel echoed the camera we just
        pushed it" is not reliably possible at the store: every adapter applies a
        foreign view imperatively, which makes its own map fire a move event and
        publish straight back under its own panel id. A pointer or wheel event
        over the map has no such ambiguity.
      */}
      <div
        style={{ width: MAP_WIDTH, marginTop: token.marginXS, position: 'relative' }}
        onPointerDownCapture={onUserGesture}
        onWheelCapture={onUserGesture}
      >
        {adapter.variant === null ? (
          <Skeleton.Node active style={{ width: MAP_WIDTH, height: MAP_HEIGHT }} />
        ) : (
          <>
            <Suspense fallback={<Skeleton.Node active style={{ width: MAP_WIDTH, height: MAP_HEIGHT }} />}>
              {/*
                The key is load-bearing. One-panel-at-a-time means switching
                libraries must be a real unmount, so each adapter's teardown runs
                and its GL context is released. Without it React would try to
                reuse the host element across two different map engines.
              */}
              <def.Component key={def.id} {...adapter} />
            </Suspense>
            {/*
              Outside the adapter on purpose: one readout, identical for every
              library, and no library's `adapterLoc` moves because of it.
            */}
            <PlayheadReadout variant={adapter.variant} bounds={adapter.bounds} />
          </>
        )}
      </div>
    </Card>
  )
}
