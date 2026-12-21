// Dev-only stand-in for the Tauri backend, so the UI can be exercised in a
// plain browser (`npm run dev`, then open http://localhost:1420). Injected by
// vite.config.ts only while serving, and does nothing inside the real app.
(() => {
  if (window.__TAURI_INTERNALS__) return
  const callbacks = new Map()
  const listeners = new Map() // event -> Set<handlerId>
  const cached = new Set()
  let nextId = 1
  window.__ttsLog = []

  const emit = (event, payload) => {
    for (const id of listeners.get(event) ?? []) callbacks.get(id)?.({ event, id, payload })
  }

  let queue = []
  let working = false
  const work = async () => {
    if (working) return
    working = true
    while (queue.length) {
      const item = queue.shift()
      await new Promise(r => setTimeout(r, 150))
      cached.add(item.key)
      window.__ttsLog.push(item.text)
      emit('tts-ready', { key: item.key, path: item.key })
      emit('tts-queue', queue.length)
    }
    working = false
  }

  const config = {
    server_exe: 'C:\\mock\\tts-server.exe', model_path: 'C:\\mock\\omnivoice-base-Q8_0.gguf',
    codec_path: 'C:\\mock\\omnivoice-tokenizer-F32.gguf', device: 'CPU', port: 8737,
    language: 'Portuguese', seed: 42, voices: [], autostart: true,
  }

  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
    transformCallback(cb) { const id = nextId++; callbacks.set(id, cb); return id },
    unregisterCallback(id) { callbacks.delete(id) },
    convertFileSrc(path) { return '/tests/browser/beep.wav?k=' + encodeURIComponent(path) },
    async invoke(cmd, args = {}) {
      switch (cmd) {
        case 'plugin:event|listen': {
          if (!listeners.has(args.event)) listeners.set(args.event, new Set())
          listeners.get(args.event).add(args.handler)
          return args.handler
        }
        case 'plugin:event|unlisten': return null
        case 'plugin:dialog|open': return 'C:\\Livros\\teste.epub'
        case 'read_book': return await (await fetch('/tests/fixtures/teste.epub')).arrayBuffer()
        case 'get_config': return structuredClone(config)
        case 'set_config': Object.assign(config, args.config); return null
        case 'server_status': return { running: true, healthy: true, registered: [], log: ['[mock] servidor simulado'] }
        case 'server_start': return null
        case 'cache_info': return ['C:\\mock\\cache', cached.size * 30000]
        case 'tts_enqueue': {
          const items = args.items.filter(i => !cached.has(i.key))
          if (args.front) {
            const keys = new Set(items.map(i => i.key))
            queue = [...items, ...queue.filter(i => !keys.has(i.key))]
          } else queue.push(...items.filter(i => !queue.some(q => q.key === i.key)))
          work()
          return queue.length
        }
        case 'tts_lookup': return args.keys.map(k => cached.has(k) ? k : null)
        case 'tts_clear': queue = []; return null
        case 'tts_pending': return queue.length
        default: console.debug('[mock] invoke', cmd, args); return null
      }
    },
  }
})()
