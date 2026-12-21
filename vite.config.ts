import { defineConfig } from 'vite'

export default defineConfig({
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  envPrefix: ['VITE_', 'TAURI_'],
  build: { target: 'es2022', outDir: 'dist' },
  plugins: [
    {
      // In a plain browser during `npm run dev`, stand in for the Tauri backend.
      // The mock returns immediately inside the real app (Tauri internals exist).
      name: 'tauri-mock',
      apply: 'serve',
      transformIndexHtml: html =>
        html.replace('<head>', '<head>\n  <script src="/tests/browser/tauri-mock.js"></script>'),
    },
  ],
})
