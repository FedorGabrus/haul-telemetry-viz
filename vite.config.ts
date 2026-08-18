import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // MapLibre 6 loads its worker from a sibling dist file and Vite must bundle
  // it as a real worker entry (see src/maps/maplibreWorker.ts). ES rather than
  // the default IIFE because that worker contains a variable dynamic import().
  worker: { format: 'es' },
  optimizeDeps: {
    // Every map library is behind a lazy chunk, so Vite does not see these
    // imports during its cold-start scan — it discovers them the first time a
    // panel mounts, re-optimises, answers the in-flight requests with
    // 504 Outdated Optimize Dep, and full-page-reloads. That reload silently
    // resets the shootout's control state, which would quietly destroy a
    // `Run all` mid-benchmark. Listing them makes the cost a one-off at start.
    include: [
      // The audio panels, behind the same kind of lazy chunk as the maps.
      // peaks.js pulls Konva in as a peer, which is the biggest single module
      // here and the one most worth pre-bundling.
      'wavesurfer.js',
      'wavesurfer.js/dist/plugins/regions.js',
      'wavesurfer.js/dist/plugins/minimap.js',
      'peaks.js',
      'waveform-data',
      'konva',
      'leaflet',
      'maplibre-gl',
      'ol/Feature.js',
      'ol/Map.js',
      'ol/View.js',
      'ol/geom/LineString.js',
      'ol/geom/Point.js',
      'ol/layer/Tile.js',
      'ol/layer/Vector.js',
      'ol/layer/WebGLVector.js',
      'ol/proj.js',
      'ol/source/Vector.js',
      'ol/source/XYZ.js',
      'ol/style/Circle.js',
      'ol/style/Fill.js',
      'ol/style/Stroke.js',
      'ol/style/Style.js',
    ],
  },
  resolve: {
    // react-plotly.js is built from the factory against a custom plotly bundle,
    // and without this it resolves its own copy of React — which then sees a
    // null dispatcher and throws "Invalid hook call" the moment it renders.
    dedupe: ['react', 'react-dom'],
  },
})
