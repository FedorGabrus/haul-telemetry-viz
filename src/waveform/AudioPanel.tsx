import { Suspense } from 'react'
import { Button, Card, Flex, Skeleton, Space, Tag, Typography, theme } from 'antd'
import { ThunderboltOutlined } from '@ant-design/icons'

import type { FrameStats } from '../bench/frameMeter'
import { WAVE_HEIGHT, WAVE_WIDTH } from '../audio/palette'
import type { AudioAdapterProps, AudioLibraryDef } from '../audio/types'

const { Text } = Typography

function CapabilityTags({ def }: { def: AudioLibraryDef }) {
  const c = def.capabilities
  return (
    <>
      <Tag color={c.peaksIntake === 'minmax-pairs' ? 'green' : c.peaksIntake === 'channel-samples' ? 'orange' : 'blue'}>
        {c.peaksIntake}
      </Tag>
      <Tag color={c.playheadSeam === 'player-adapter' ? 'green' : c.playheadSeam === 'owns-it' ? 'blue' : 'orange'}>
        {c.playheadSeam}
      </Tag>
      <Tag color={c.regions === 'native' ? 'green' : c.regions === 'plugin' ? 'orange' : 'default'}>
        {c.regions} regions
      </Tag>
      {c.overview ? <Tag color="green">overview</Tag> : <Tag color="red">no overview</Tag>}
      {!c.ownsPlayback && <Tag>no playback</Tag>}
      <Tag color={def.licence === 'LGPL-3.0' ? 'red' : 'default'}>{def.licence}</Tag>
    </>
  )
}

export interface AudioPanelProps {
  def: AudioLibraryDef
  adapter: AudioAdapterProps
  stats: { flight: FrameStats | null; playback: FrameStats | null } | null
  benchmarking: boolean
  onRunBenchmark: (id: string) => void
}

export function AudioPanel({ def, adapter, stats, benchmarking, onRunBenchmark }: AudioPanelProps) {
  const { token } = theme.useToken()

  return (
    <Card
      size="small"
      title={
        <Flex align="center" gap={token.marginSM} wrap>
          <Text strong>{def.name}</Text>
          <Text type="secondary" style={{ fontSize: token.fontSizeSM, fontWeight: 400 }}>
            {def.version === '—' ? '' : `v${def.version}`}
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
      <div style={{ width: WAVE_WIDTH, marginTop: token.marginXS }}>
        {adapter.peaks === null ? (
          <Skeleton.Node active style={{ width: WAVE_WIDTH, height: WAVE_HEIGHT }} />
        ) : (
          <Suspense fallback={<Skeleton.Node active style={{ width: WAVE_WIDTH, height: WAVE_HEIGHT }} />}>
            {/*
              The key is load-bearing, same as on /track. One panel at a time
              means switching library must be a real unmount, so each adapter's
              teardown runs — wavesurfer holds a detached media element and
              peaks.js a Konva stage, and React would otherwise try to reuse one
              host element across two different engines.
            */}
            <def.Component key={`${def.id}-${adapter.mode}`} {...adapter} />
          </Suspense>
        )}
      </div>
    </Card>
  )
}
