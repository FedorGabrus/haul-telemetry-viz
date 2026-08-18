import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  resolve: {
    // react-plotly.js is built from the factory against a custom plotly bundle,
    // and without this it resolves its own copy of React — which then sees a
    // null dispatcher and throws "Invalid hook call" the moment it renders.
    dedupe: ['react', 'react-dom'],
  },
})
