import {defineConfig} from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2020',
    outDir: 'dist',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    fs: {
      // The experimental tracker worker imports the shared vision module from
      // server/src/modules/vision (single source of truth for FAST/BRIEF/RANSAC/LK).
      allow: ['..'],
    },
    proxy: {
      '/api': 'http://127.0.0.1:3000',
      '/media': 'http://127.0.0.1:3000',
      '/targets': 'http://127.0.0.1:3000',
    },
  },
})
