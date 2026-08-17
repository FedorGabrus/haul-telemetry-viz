import { Card, Flex, Layout, Space, Tag, Typography, theme } from 'antd'
import { LineChartOutlined } from '@ant-design/icons'

const { Header, Content, Footer } = Layout
const { Title, Text, Paragraph } = Typography

interface Stream {
  /** Label shown on the card. */
  name: string
  /** File(s) under `data/` that back this stream. */
  source: string
  description: string
}

/**
 * The recorded streams sitting in `data/`, copied from one logger session.
 * Nothing here is parsed yet — this is the scaffold's inventory, not results.
 */
const streams: Stream[] = [
  {
    name: 'Accelerometer',
    source: 'accel_log-*.csv',
    description: 'Timestamped x / y / z samples with a time source column.',
  },
  {
    name: 'GPS',
    source: 'raw_gps_log-*.txt',
    description: 'Raw NMEA sentences ($GNRMC, $GNGGA, $GNGSA …).',
  },
  {
    name: 'Microphone',
    source: 'mic-*.opus',
    description: 'Segmented Opus audio, aligned by file anchors.',
  },
  {
    name: 'Anchors',
    source: 'file_anchors.jsonl',
    description: 'Monotonic-to-wall-clock offsets used to align the streams.',
  },
]

function App() {
  const { token } = theme.useToken()

  return (
    // antd's <App> wraps children in an auto-height div, so a percentage
    // min-height would collapse to the content height — use the viewport unit.
    <Layout style={{ minHeight: '100dvh' }}>
      <Header>
        <Flex align="center" gap={token.marginXS} style={{ height: '100%' }}>
          <LineChartOutlined
            style={{ color: token.colorWhite, fontSize: token.fontSizeLG }}
          />
          <Text strong style={{ color: token.colorWhite, fontSize: token.fontSizeLG }}>
            Data Viz Test
          </Text>
        </Flex>
      </Header>

      <Content style={{ padding: token.paddingLG }}>
        <Space orientation="vertical" size="large" style={{ width: '100%' }}>
          <div>
            <Title level={3} style={{ marginBottom: token.marginXS }}>
              Scaffold ready
            </Title>
            <Paragraph type="secondary" style={{ marginBottom: 0 }}>
              React {'·'} TypeScript {'·'} Vite, with Ant Design as the UI
              library. The streams below are the files present in{' '}
              <Text code>data/</Text> — none of them are read yet.
            </Paragraph>
          </div>

          <Flex wrap gap={token.margin}>
            {streams.map((stream) => (
              <Card
                key={stream.name}
                title={stream.name}
                extra={<Tag>not wired up</Tag>}
                style={{ flex: '1 1 260px', minWidth: 260 }}
              >
                <Space orientation="vertical" size={token.marginXXS}>
                  <Text code>{stream.source}</Text>
                  <Text type="secondary">{stream.description}</Text>
                </Space>
              </Card>
            ))}
          </Flex>
        </Space>
      </Content>

      <Footer style={{ textAlign: 'center' }}>
        <Text type="secondary">Haul truck black box {'—'} visualisation test bed</Text>
      </Footer>
    </Layout>
  )
}

export default App
