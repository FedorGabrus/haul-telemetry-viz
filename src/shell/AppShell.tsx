import { Suspense } from 'react'
import { Link, Outlet, useLocation } from 'react-router-dom'
import { Layout, Menu, Skeleton, theme } from 'antd'
import { EnvironmentOutlined, LineChartOutlined } from '@ant-design/icons'

/**
 * The nav strip and the outer full-height Layout.
 *
 * Each page keeps its own `Header` as a sub-header — the shell owns only the
 * `100dvh` frame and the route switch, so the two views stay independent of one
 * another.
 */
export function AppShell() {
  const { token } = theme.useToken()
  const { pathname } = useLocation()
  const selected = pathname.startsWith('/track') ? 'track' : 'charts'

  return (
    <Layout style={{ minHeight: '100dvh' }}>
      <Menu
        mode="horizontal"
        selectedKeys={[selected]}
        style={{ paddingInline: token.paddingSM, borderBottom: `1px solid ${token.colorSplit}` }}
        items={[
          { key: 'charts', icon: <LineChartOutlined />, label: <Link to="/charts">Charts</Link> },
          { key: 'track', icon: <EnvironmentOutlined />, label: <Link to="/track">Track</Link> },
        ]}
      />
      <Suspense fallback={<Skeleton active style={{ padding: token.paddingLG }} />}>
        <Outlet />
      </Suspense>
    </Layout>
  )
}
