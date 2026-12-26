import { defineConfig } from 'vite'

export default defineConfig({
  clearScreen: false,
  // The port that src-tauri/tauri.conf.json loads while you work on the app.
  server: { port: 1420, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  // Nothing is inlined: the window's content security policy only allows the app's own files.
  build: { outDir: 'dist', emptyOutDir: true, assetsInlineLimit: 0 },
})
