// Dev-only stand-in for the Tauri backend, so the UI can be exercised in a
// plain browser (`npm run dev`, then open http://localhost:1420). Injected by
// vite.config.ts only while serving, and does nothing inside the real app.
(() => {
  if (window.__TAURI_INTERNALS__) return
  const callbacks = new Map()
  let nextId = 1

  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
    transformCallback(cb) { const id = nextId++; callbacks.set(id, cb); return id },
    unregisterCallback(id) { callbacks.delete(id) },
    async invoke(cmd, args = {}) {
      switch (cmd) {
        case 'plugin:event|listen': return args.handler
        case 'plugin:event|unlisten': return null
        case 'plugin:dialog|open': return 'C:\\Livros\\teste.epub'
        case 'read_book': return await (await fetch('/tests/fixtures/teste.epub')).arrayBuffer()
        default: console.debug('[mock] invoke', cmd, args); return null
      }
    },
  }
})()
