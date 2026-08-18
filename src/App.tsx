import { lazy } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AppShell } from './shell/AppShell'

/**
 * Both pages are lazy so neither route pays for the other's bundle. That
 * matters much more now than it did with one view: deck.gl, OpenLayers, Leaflet
 * and MapLibre together are several megabytes, and none of them belongs on the
 * chart route.
 *
 * `BrowserRouter` rather than `HashRouter` because Vite's dev server and
 * `vite preview` both fall back to index.html. A dumber static host would need
 * the hash version.
 */
const ShootoutPage = lazy(() => import('./shootout/ShootoutPage').then((m) => ({ default: m.ShootoutPage })))
const TrackPage = lazy(() => import('./track/TrackPage').then((m) => ({ default: m.TrackPage })))

function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<Navigate to="/charts" replace />} />
          <Route path="charts" element={<ShootoutPage />} />
          <Route path="track" element={<TrackPage />} />
          <Route path="*" element={<Navigate to="/charts" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  )
}

export default App
