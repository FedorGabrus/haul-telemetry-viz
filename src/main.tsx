import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App as AntdApp, ConfigProvider } from 'antd'
import type { ThemeConfig } from 'antd'
import 'antd/dist/reset.css'
import './index.css'
import App from './App.tsx'

/**
 * Single source of truth for the look of the app. Prefer adding tokens here
 * over writing CSS, so components stay consistent.
 */
const theme: ThemeConfig = {
  token: {
    colorPrimary: '#1668dc',
    borderRadius: 6,
  },
}

const root = document.getElementById('root')

if (!root) {
  throw new Error('Root element #root not found in index.html')
}

createRoot(root).render(
  <StrictMode>
    <ConfigProvider theme={theme}>
      {/* AntdApp provides the context that message/notification/modal hooks need. */}
      <AntdApp>
        <App />
      </AntdApp>
    </ConfigProvider>
  </StrictMode>,
)
