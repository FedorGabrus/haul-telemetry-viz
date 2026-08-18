import { Suspense } from 'react'
import { Link, Outlet, useLocation } from 'react-router-dom'
import { Layout, Menu, Skeleton, theme } from 'antd'
import { AudioOutlined, EnvironmentOutlined, LineChartOutlined } from '@ant-design/icons'

/**
 * The nav strip and the outer full-height Layout.
 *
 * Each page keeps its own `Header` as a sub-header — the shell owns only the
 * `100dvh` frame and the route switch, so the three views stay independent of
 * one another.
 */
export function AppShell() {
  const { token } = theme.useToken()
  const { pathname } = useLocation()
  // Ordered checks rather than a lookup: the fallback is `charts`, which is
  // also the index and the catch-all route, so an unknown path highlights the
  // tab it will actually be redirected to.
  const selected = pathname.startsWith('/track')
    ? 'track'
    : pathname.startsWith('/audio')
      ? 'audio'
      : 'charts'

  return (
    <Layout style={{ minHeight: '100dvh' }}>
      <Menu
        mode="horizontal"
        selectedKeys={[selected]}
        style={{ paddingInline: token.paddingSM, borderBottom: `1px solid ${token.colorSplit}` }}
        items={[
          { key: 'charts', icon: <LineChartOutlined />, label: <Link to="/charts">Charts</Link> },
          { key: 'track', icon: <EnvironmentOutlined />, label: <Link to="/track">Track</Link> },
          { key: 'audio', icon: <AudioOutlined />, label: <Link to="/audio">Audio</Link> },
        ]}
      />
      <Suspense fallback={<Skeleton active style={{ padding: token.paddingLG }} />}>
        <Outlet />
      </Suspense>
    </Layout>
  )
}
