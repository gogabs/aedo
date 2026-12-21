import './lib/foliate-js/view.js'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { ReadAloud, generateBook, type VoiceChoice } from './read-aloud.ts'
import { FORMATS, type Format, type SpeechOptions } from './segment.ts'
import { BookNav } from './book-nav.ts'
import { sounds } from './sounds.ts'

// ---------- helpers ----------
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T
// Settings, recent books and bookmarks saved before the rename (Lume → Aedo).
for (const k of Object.keys(localStorage)) {
  if (!k.startsWith('lume:')) continue
  const nk = 'aedo:' + k.slice(5)
  if (localStorage.getItem(nk) === null) localStorage.setItem(nk, localStorage.getItem(k)!)
  localStorage.removeItem(k)
}
const store = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem('aedo:' + k); return v ? JSON.parse(v) : d } catch { return d } },
  set(k: string, v: unknown) { localStorage.setItem('aedo:' + k, JSON.stringify(v)) },
}
let toastTimer = 0
/** Short message, also announced by screen readers (role=status). */
function toast(msg: string, ms = 3500) {
  const t = $('#toast')
  t.textContent = msg
  t.classList.add('show')
  clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => t.classList.remove('show'), ms)
}
const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p
const percent = new Intl.NumberFormat('pt-BR', { style: 'percent' })

function langString(x: unknown): string {
  if (!x) return ''
  if (typeof x === 'string') return x
  if (Array.isArray(x)) return x.map(langString).join(', ')
  if (typeof x === 'object') {
    const o = x as Record<string, unknown>
    if ('name' in o) return langString(o.name)
    const first = Object.values(o)[0]
    return langString(first)
  }
  return String(x)
}

// ---------- settings (UI prefs) ----------
interface Prefs {
  theme: string; flow: string; fontSize: number; speed: number; voice: string
  liveSteps: number; bgSteps: number; sidebar: boolean; tab: string; speech: SpeechOptions
  soundOn: boolean; soundVolumes: { page: number; chapter: number; signal: number }
}
const prefs: Prefs = {
  theme: 'light', flow: 'paginated', fontSize: 100, speed: 1, voice: 'narradora-1', liveSteps: 16, bgSteps: 32,
  sidebar: false, tab: 'toc', speech: { formats: [...FORMATS], structures: true },
  soundOn: true, soundVolumes: { page: 0.5, chapter: 0.5, signal: 0.5 },
  ...store.get<Partial<Prefs>>('prefs', {}),
}
// 8 steps was dropped as an option (too low quality).
if (prefs.liveSteps < 12) prefs.liveSteps = 16
if (prefs.bgSteps < 12) prefs.bgSteps = 32
// The automatic voice was removed: it changed voice on every chunk.
if (!prefs.voice) prefs.voice = 'narradora-1'
const savePrefs = () => store.set('prefs', prefs)
function applySoundPrefs() {
  sounds.enabled = prefs.soundOn
  sounds.volumes = Object.assign({ page: 0.5, chapter: 0.5, signal: 0.5 }, prefs.soundVolumes)
}
applySoundPrefs()

const THEMES: Record<string, { bg: string; fg: string; link: string; hl: string; accent: string }> = {
  light: { bg: '#fbfaf7', fg: '#22201c', link: '#9a5b1a', hl: 'rgba(224, 169, 95, .35)', accent: '#b4752d' },
  sepia: { bg: '#f4ecd8', fg: '#3b3024', link: '#8a4f17', hl: 'rgba(196, 128, 50, .30)', accent: '#9b5f22' },
  dark: { bg: '#1b1a1d', fg: '#dcd7cd', link: '#e0a95f', hl: 'rgba(224, 169, 95, .28)', accent: '#e0a95f' },
}

function bookCSS(): string {
  const t = THEMES[prefs.theme] ?? THEMES.light
  const dark = prefs.theme === 'dark'
  return `
    @namespace epub "http://www.idpf.org/2007/ops";
    html { color-scheme: ${dark ? 'dark' : 'light'}; font-size: ${prefs.fontSize}% !important; }
    html, body { background: ${t.bg} !important; color: ${t.fg} !important; }
    ${dark || prefs.theme === 'sepia' ? `body *:not(img):not(svg):not(svg *) { color: inherit !important; background-color: transparent !important; border-color: ${t.fg}33 !important; }` : ''}
    a:link, a:visited { color: ${t.link} !important; }
    p, li, blockquote, dd { line-height: 1.6; text-align: justify; hyphens: auto; -webkit-hyphens: auto; widows: 2; orphans: 2; }
    [align="center"] { text-align: center; }
    pre { white-space: pre-wrap !important; }
    img, svg { max-width: 100%; height: auto; }
    aside[epub|type~="footnote"], aside[epub|type~="endnote"], aside[epub|type~="note"], aside[epub|type~="rearnote"] { display: none; }
    ::highlight(aedo-tts) { background-color: ${t.hl}; color: inherit; }
    ::selection { background: ${t.hl}; }
    [tabindex="-1"]:focus { outline: 2px solid ${t.accent}; outline-offset: 3px; border-radius: 2px; }
    .aedo-bookmark { display: inline-block; width: .7em; height: 1em; margin-right: .45em; vertical-align: -.1em;
      background: ${t.accent} !important; clip-path: polygon(0 0, 100% 0, 100% 100%, 50% 72%, 0 100%); }
    .aedo-bookmark:focus { outline-offset: 2px; clip-path: none; }
  `
}

// ---------- reader state ----------
let view: FoliateView | null = null
let tts: ReadAloud | null = null
let nav: BookNav | null = null
let currentPath = ''
let tocLinks: { href: string; el: HTMLAnchorElement }[] = []

function applyTheme() {
  document.body.dataset.theme = prefs.theme
  document.body.classList.toggle('scrolled', prefs.flow === 'scrolled')
  if (view) {
    view.renderer.setAttribute('flow', prefs.flow)
    view.renderer.setStyles(bookCSS())
  }
}

async function openBook(path: string) {
  try {
    const buf = await invoke<ArrayBuffer>('read_book', { path })
    const file = new File([buf], fileName(path))
    closeBook()
    view = document.createElement('foliate-view') as FoliateView
    $('#view-host').append(view)
    await view.open(file)
    currentPath = path
    const { book } = view

    view.renderer.setAttribute('margin', '48px')
    view.renderer.setAttribute('gap', '6%')
    view.renderer.setAttribute('max-inline-size', '720px')
    view.renderer.setAttribute('max-column-count', '2')
    applyTheme()

    view.addEventListener('load', onLoad as EventListener)
    view.addEventListener('relocate', onRelocate as EventListener)

    const title = langString(book.metadata?.title) || fileName(path)
    const author = langString(book.metadata?.author)
    document.title = `${title} — Aedo`
    renderAbout(book, title, author)
    buildTOC(book.toc ?? [])

    nav = new BookNav(view, path)
    nav.onChange = renderBookmarks
    nav.onSound = n => sounds.play(n === 'chapter' ? 'chapter-start' : n)
    renderBookmarks()

    tts = new ReadAloud(view)
    tts.setSpeed(prefs.speed)
    tts.voice = voiceChoice()
    tts.liveSteps = prefs.liveSteps
    tts.speech = prefs.speech
    tts.addEventListener('state', e => { updatePlayButton((e as CustomEvent).detail); stateSounds((e as CustomEvent).detail) })
    tts.addEventListener('speaking', () => {
      sounds.stopWaiting()
      sounds.speaking = true
      if (justStarted) { justStarted = false; sounds.play('start') }
    })
    tts.addEventListener('page', () => { if (prefs.flow === 'paginated') sounds.play('page') })
    tts.onChapterEnd = () => sounds.play('chapter-end')
    tts.onChapterStart = () => sounds.play('chapter-start')
    tts.addEventListener('end', () => sounds.play('chapter-end').then(() => sounds.play('end')))
    tts.addEventListener('error', () => sounds.play('error'))
    tts.addEventListener('status', e => { setStatus((e as CustomEvent).detail); toast((e as CustomEvent).detail) })

    $('#library').hidden = true
    $('#reader').hidden = false
    setSidebar(prefs.sidebar)

    const last = store.get<string | null>('pos:' + path, null)
    await view.init({ lastLocation: last ?? undefined, showTextStart: !last })
    // Start generating a little ahead right away, so play rarely has to wait.
    tts.prepareAhead()

    const recent = store.get<{ path: string; title: string; author: string }[]>('recent', [])
      .filter(r => r.path !== path)
    recent.unshift({ path, title, author })
    store.set('recent', recent.slice(0, 12))
  } catch (e) {
    console.error(e)
    toast(`Não consegui abrir o livro: ${e}`)
    closeBook()
  }
}

function closeBook() {
  tts?.stop()
  invoke('tts_clear')
  tts = null
  nav = null
  view?.close()
  view?.remove()
  view = null
  currentPath = ''
  $('#reader').hidden = true
  $('#library').hidden = false
  document.title = 'Aedo'
  renderRecent()
}

function onLoad(e: CustomEvent<{ doc: Document; index: number }>) {
  const { doc, index } = e.detail
  tts?.onSectionLoad(index)
  nav?.inject(doc, index)
  doc.addEventListener('keydown', onKey)
  // Double-click a sentence to read from there.
  doc.addEventListener('dblclick', ev => {
    const pos = (doc as Document & { caretRangeFromPoint?(x: number, y: number): Range | null })
      .caretRangeFromPoint?.(ev.clientX, ev.clientY)
    if (!pos || !tts) return
    doc.getSelection()?.removeAllRanges()
    tts.playFrom(doc, { node: pos.startContainer, offset: pos.startOffset })
  })
}

function onRelocate(e: CustomEvent<FoliateLocation>) {
  const loc = e.detail
  $<HTMLInputElement>('#progress').value = String(loc.fraction ?? 0)
  const pct = percent.format(loc.fraction ?? 0)
  const label = loc.tocItem?.label?.trim()
  $('#location').textContent = label ? `${label} · ${pct}` : pct
  $<HTMLInputElement>('#progress').setAttribute('aria-valuetext', label ? `${pct}, ${label}` : pct)
  if (currentPath && loc.cfi) store.set('pos:' + currentPath, loc.cfi)
  const href = loc.tocItem?.href
  for (const t of tocLinks) {
    const cur = t.href === href
    t.el.classList.toggle('current', cur)
    if (cur) t.el.setAttribute('aria-current', 'location')
    else t.el.removeAttribute('aria-current')
  }
}

function buildTOC(toc: FoliateTocItem[]) {
  tocLinks = []
  const make = (items: FoliateTocItem[]): HTMLOListElement => {
    const ol = document.createElement('ol')
    for (const item of items) {
      const li = document.createElement('li')
      const a = document.createElement('a')
      a.href = '#'
      a.textContent = item.label?.trim() || '—'
      a.addEventListener('click', async ev => {
        ev.preventDefault()
        await view?.goTo(item.href)
        focusBook()
      })
      tocLinks.push({ href: item.href, el: a })
      li.append(a)
      if (item.subitems?.length) li.append(make(item.subitems))
      ol.append(li)
    }
    return ol
  }
  $('#toc').replaceChildren(make(toc))
}

function renderAbout(book: FoliateBook, title: string, author: string) {
  const m = book.metadata ?? {}
  const cover = $<HTMLImageElement>('#cover')
  cover.removeAttribute('src')
  Promise.resolve(book.getCover?.()).then(blob => { if (blob) cover.src = URL.createObjectURL(blob) }).catch(() => {})
  const lang = langString(m.language)
  const fields: [string, string][] = [
    ['Título', title], ['Autoria', author], ['Editora', langString(m.publisher)],
    ['Publicação', m.published ? new Date(m.published).getFullYear().toString() : ''],
    ['Idioma', lang ? (new Intl.DisplayNames(['pt-BR'], { type: 'language' }).of(lang) ?? lang) : ''],
    ['Assuntos', langString(m.subject)], ['Arquivo', fileName(currentPath)],
  ]
  const dl = $('#about')
  dl.replaceChildren()
  for (const [k, v] of fields) {
    if (!v || v === 'NaN') continue
    const dt = document.createElement('dt'), dd = document.createElement('dd')
    dt.textContent = k
    dd.textContent = v
    dl.append(dt, dd)
  }
  if (m.description) {
    const dt = document.createElement('dt'), dd = document.createElement('dd')
    dt.textContent = 'Descrição'
    // Descriptions are often HTML: keep only the text.
    dd.textContent = new DOMParser().parseFromString(m.description, 'text/html').body.textContent?.trim() ?? ''
    dl.append(dt, dd)
  }
}

// ---------- sidebar ----------
function setSidebar(open: boolean) {
  prefs.sidebar = open
  savePrefs()
  $('#sidebar').hidden = !open
  $('#sidebar-toggle').setAttribute('aria-expanded', String(open))
  selectTab(prefs.tab, false)
}

function selectTab(name: string, focus = true) {
  const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('#sidebar [role=tab]'))
  const tab = tabs.find(t => t.id === 'tab-' + name) ?? tabs[0]
  prefs.tab = tab.id.slice(4)
  savePrefs()
  for (const t of tabs) {
    const on = t === tab
    t.setAttribute('aria-selected', String(on))
    t.tabIndex = on ? 0 : -1
    $('#' + t.getAttribute('aria-controls')).hidden = !on
  }
  if (focus) tab.focus()
}

function openPanel(name: string) {
  if (!prefs.sidebar) setSidebar(true)
  selectTab(name)
}

function renderBookmarks() {
  const list = $('#bookmarks')
  list.replaceChildren()
  const marks = nav?.marks ?? []
  $('#bookmarks-empty').hidden = marks.length > 0
  for (const m of marks) {
    const li = document.createElement('li')
    const go = document.createElement('button')
    go.className = 'mark-go'
    const where = document.createElement('span')
    where.className = 'muted'
    where.textContent = m.chapter
    const text = document.createElement('span')
    text.textContent = m.label
    go.append(text, where)
    go.addEventListener('click', async () => { await nav?.goTo(m.id); sounds.play('bookmark-hit') })
    const del = document.createElement('button')
    del.className = 'icon'
    del.setAttribute('aria-label', `Remover marcador: ${m.label}`)
    del.title = 'Remover marcador'
    del.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>'
    del.addEventListener('click', () => {
      const next = li.nextElementSibling?.querySelector('button') ?? li.previousElementSibling?.querySelector('button')
      nav?.remove(m.id)
      sounds.play('bookmark-remove')
      toast('Marcador removido')
      ;(next as HTMLElement | null ?? $('#tab-marks')).focus()
    })
    li.append(go, del)
    list.append(li)
  }
}

function addBookmark() {
  if (!nav) return
  const bm = nav.add(tts?.currentElement ?? null)
  sounds.play(bm ? 'bookmark-add' : 'limit')
  toast(bm ? `Marcador adicionado: ${bm.label}` : 'Já existe um marcador aqui')
}

/** Move keyboard focus into the book, onto the paragraph at the top of the page. */
function focusBook() {
  if (!nav) return
  if (!nav.focusedBlock()) nav.moveParagraph(1)
}

// ---------- player ----------
let lastState = 'stopped'
let justStarted = false
function stateSounds(state: string) {
  const active = (s: string) => s === 'playing' || s === 'waiting'
  if (active(state) && !active(lastState)) justStarted = true
  if (state === 'waiting') sounds.startWaiting()
  else sounds.stopWaiting()
  if (!active(state)) sounds.speaking = false
  if (state === 'paused' && active(lastState)) sounds.play('pause')
  lastState = state
}

/** Turn the page with a page sound (a knock at the start/end of the book). */
async function turnPage(dir: 'left' | 'right') {
  if (!view) return
  const before = view.lastLocation?.cfi
  await (dir === 'left' ? view.goLeft() : view.goRight())
  if (view.lastLocation?.cfi === before) sounds.play('limit')
  else sounds.play('page')
}

async function goChapter(delta: 1 | -1) {
  if (!view) return
  const sections = view.book.sections
  let i = (view.renderer.getContents()[0]?.index ?? 0) + delta
  while (i >= 0 && i < sections.length && sections[i].linear === 'no') i += delta
  if (i < 0 || i >= sections.length) return sounds.play('limit')
  sounds.play('chapter-start')
  await view.renderer.goTo({ index: i })
}
function updatePlayButton(state: string) {
  const b = $('#play')
  const on = state === 'playing' || state === 'waiting'
  b.classList.toggle('active', on)
  b.classList.toggle('waiting', state === 'waiting')
  b.setAttribute('aria-label', on ? 'Pausar leitura' : 'Ler em voz alta')
  b.title = on ? 'Pausar leitura (espaço)' : 'Ler em voz alta (espaço)'
  if (state === 'waiting') setStatus(serverReady ? 'Gerando voz…' : 'Aguardando o motor de voz…')
  else if (state === 'playing') setStatus(queueStatus())
  else if (state === 'stopped') setStatus('')
}
let pending = 0
const queueStatus = () => pending > 0 ? `${pending} trechos na fila` : ''
function setStatus(s: string) { $('#status').textContent = s }

/** Play/pause; starting from the focused paragraph when there is one. */
function togglePlay() {
  if (!tts) return
  const focused = nav?.focusedBlock()
  if (tts.state !== 'playing' && tts.state !== 'waiting' && focused) tts.playFromElement(focused)
  else tts.toggle()
}

let generatingBook = false
listen<number>('tts-queue', e => {
  pending = e.payload
  if (generatingBook && pending === 0) { generatingBook = false; sounds.play('gen-done'); toast('Geração em segundo plano concluída') }
  if (tts?.state === 'playing' || tts?.state === 'stopped' || tts?.state === 'paused') setStatus(queueStatus())
})

// ---------- library ----------
function renderRecent() {
  const list = $('#recent')
  list.replaceChildren()
  for (const r of store.get<{ path: string; title: string; author: string }[]>('recent', [])) {
    const li = document.createElement('li')
    const b = document.createElement('button')
    const t = document.createElement('span')
    t.textContent = r.author ? `${r.title} — ${r.author}` : r.title
    const p = document.createElement('span')
    p.className = 'path'
    p.textContent = r.path
    b.append(t, p)
    b.addEventListener('click', () => openBook(r.path))
    li.append(b)
    list.append(li)
  }
}

async function pickBook() {
  const path = await openDialog({
    multiple: false,
    filters: [{ name: 'Livros', extensions: ['epub', 'mobi', 'azw', 'azw3', 'kf8', 'fb2', 'fbz', 'cbz', 'zip'] }],
  })
  if (typeof path === 'string') openBook(path)
}

// ---------- keyboard ----------
function onKey(e: KeyboardEvent) {
  const target = e.target as HTMLElement
  if (target?.closest?.('input, textarea, select, dialog, [role=tablist], #sidebar, button')) {
    // Space and arrows keep their normal meaning on controls.
    return
  }
  if (e.ctrlKey || e.altKey || e.metaKey) return
  switch (e.key) {
    case ' ': e.preventDefault(); togglePlay(); break
    case 'ArrowLeft': case 'PageUp': e.preventDefault(); turnPage('left'); break
    case 'ArrowRight': case 'PageDown': e.preventDefault(); turnPage('right'); break
    case 'ArrowUp': e.preventDefault(); nav?.moveParagraph(-1); break
    case 'ArrowDown': e.preventDefault(); nav?.moveParagraph(1); break
    case 'm': case 'M': addBookmark(); break
    case '[': tts?.skip(-1); break
    case ']': tts?.skip(1); break
  }
}

// ---------- engine / settings dialog ----------
interface Voice { name: string; ref_text: string; wav_path: string }
interface Config {
  server_exe: string; model_path: string; codec_path: string; device: string; port: number
  language: string; seed: number; voices: Voice[]; autostart: boolean
}
interface ServerStatus { running: boolean; healthy: boolean; registered: string[]; log: string[] }

let serverReady = false
let config: Config

async function loadConfig() {
  config = await invoke<Config>('get_config')
  $<HTMLInputElement>('#cfg-exe').value = config.server_exe
  $<HTMLInputElement>('#cfg-model').value = config.model_path
  $<HTMLInputElement>('#cfg-codec').value = config.codec_path
  $<HTMLSelectElement>('#cfg-device').value = config.device
  $<HTMLInputElement>('#cfg-port').value = String(config.port)
  $<HTMLInputElement>('#cfg-autostart').checked = config.autostart
  renderVoices()
}

// Shipped with the app (registered by the Rust side on every engine start).
const BUILTIN_VOICES: [string, string][] = [
  ['narradora-1', 'Narradora 1 (feminina)'],
  ['narradora-2', 'Narradora 2 (feminina, grave)'],
  ['narrador-3', 'Narrador 3 (masculino)'],
  ['narrador-4', 'Narrador 4 (masculino, grave)'],
]
const isBuiltin = (name: string) => BUILTIN_VOICES.some(([id]) => id === name)

function renderVoices() {
  const sel = $<HTMLSelectElement>('#voice')
  sel.replaceChildren(...BUILTIN_VOICES.map(([id, label]) => new Option(label, id)))
  for (const v of config.voices) sel.append(new Option(v.name, v.name))
  if (!isBuiltin(prefs.voice) && !config.voices.some(v => v.name === prefs.voice)) prefs.voice = BUILTIN_VOICES[0][0]
  sel.value = prefs.voice
  $('#remove-voice').toggleAttribute('disabled', isBuiltin(prefs.voice))
}

function voiceChoice(): VoiceChoice {
  return { voice: prefs.voice, instruct: '' }
}

function onVoiceChanged() {
  savePrefs()
  tts?.setVoice(voiceChoice())
}

const FORMAT_LABELS: Record<Format, string> = {
  riscado: 'Riscado', negrito: 'Negrito', 'itálico': 'Itálico', marcado: 'Marcado', sublinhado: 'Sublinhado',
}
function renderSpeechOptions() {
  const box = $('#speech-formats')
  box.replaceChildren()
  for (const f of FORMATS) {
    const label = document.createElement('label')
    label.className = 'check'
    const cb = document.createElement('input')
    cb.type = 'checkbox'
    cb.checked = prefs.speech.formats.includes(f)
    cb.addEventListener('change', () => {
      prefs.speech = { ...prefs.speech, formats: FORMATS.filter(x => x === f ? cb.checked : prefs.speech.formats.includes(x)) }
      onSpeechChanged()
    })
    label.append(cb, ` ${FORMAT_LABELS[f]}`)
    box.append(label)
  }
  $<HTMLInputElement>('#speech-structures').checked = prefs.speech.structures
}
function onSpeechChanged() {
  savePrefs()
  tts?.setSpeech(prefs.speech)
}

async function refreshServer() {
  const s = await invoke<ServerStatus>('server_status')
  serverReady = s.healthy
  const dot = $('#server-dot')
  dot.className = 'dot ' + (s.healthy ? 'ok' : s.running ? 'loading' : 'off')
  $('#server-state').textContent = s.healthy ? 'pronto' : s.running ? 'carregando…' : 'parado'
  const log = $('#server-log')
  const atBottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 4
  log.textContent = s.log.slice(-60).join('\n')
  if (atBottom) log.scrollTop = log.scrollHeight
  const [dir, bytes] = await invoke<[string, number]>('cache_info')
  $('#cache-info').textContent = `Cache: ${(bytes / 1048576).toFixed(0)} MB`
  $('#cache-info').title = dir
}

let pollTimer = 0
function openSettings() {
  loadConfig()
  $<HTMLSelectElement>('#theme').value = prefs.theme
  $<HTMLSelectElement>('#flow').value = prefs.flow
  $<HTMLInputElement>('#font-size').value = String(prefs.fontSize)
  $<HTMLSelectElement>('#bg-steps').value = String(prefs.bgSteps)
  refreshServer()
  pollTimer = window.setInterval(refreshServer, 1500)
  $<HTMLDialogElement>('#settings').showModal()
}

async function restartServer() {
  config = {
    ...config,
    server_exe: $<HTMLInputElement>('#cfg-exe').value.trim(),
    model_path: $<HTMLInputElement>('#cfg-model').value.trim(),
    codec_path: $<HTMLInputElement>('#cfg-codec').value.trim(),
    device: $<HTMLSelectElement>('#cfg-device').value,
    port: parseInt($<HTMLInputElement>('#cfg-port').value, 10) || 8737,
    autostart: $<HTMLInputElement>('#cfg-autostart').checked,
  }
  await invoke('set_config', { config })
  toast('Iniciando o motor de voz…')
  try {
    await invoke('server_start')
    toast('Motor de voz pronto')
  } catch (e) {
    toast(`${e}`, 8000)
  }
  refreshServer()
}

function wireUI() {
  $('#open-book').addEventListener('click', pickBook)
  $('#close-book').addEventListener('click', closeBook)
  $('#play').addEventListener('click', togglePlay)
  $('#add-bookmark').addEventListener('click', addBookmark)
  $('#prev-page').addEventListener('click', () => turnPage('left'))
  $('#next-page').addEventListener('click', () => turnPage('right'))
  $('#prev-chapter').addEventListener('click', () => goChapter(-1))
  $('#next-chapter').addEventListener('click', () => goChapter(1))
  // Sounds
  const soundOn = $<HTMLInputElement>('#sound-on')
  soundOn.checked = prefs.soundOn
  soundOn.addEventListener('change', () => { prefs.soundOn = soundOn.checked; savePrefs(); applySoundPrefs(); sounds.play('bookmark-add') })
  // One slider per group; changing it plays a sample of that group.
  const samples = { page: 'page', chapter: 'chapter-start', signal: 'bookmark-add' } as const
  for (const group of ['page', 'chapter', 'signal'] as const) {
    const input = $<HTMLInputElement>(`#sound-vol-${group}`)
    input.value = String(Math.round(sounds.volumes[group] * 100))
    input.addEventListener('change', () => {
      prefs.soundVolumes = { ...sounds.volumes, [group]: +input.value / 100 }
      savePrefs(); applySoundPrefs(); sounds.play(samples[group])
    })
  }
  $('#sidebar-toggle').addEventListener('click', () => {
    setSidebar(!prefs.sidebar)
    if (prefs.sidebar) selectTab(prefs.tab)
  })
  $('#skip-back').addEventListener('click', () => tts?.skip(-1))
  $('#skip-fwd').addEventListener('click', () => tts?.skip(1))
  $('#progress').addEventListener('change', e => view?.goToFraction(parseFloat((e.target as HTMLInputElement).value)))

  // Tabs: arrows move between tabs (automatic activation), Home/End jump.
  $('#sidebar [role=tablist]').addEventListener('keydown', e => {
    const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('#sidebar [role=tab]'))
    const i = tabs.indexOf(document.activeElement as HTMLButtonElement)
    let n = -1
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') n = (i + 1) % tabs.length
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') n = (i - 1 + tabs.length) % tabs.length
    else if (e.key === 'Home') n = 0
    else if (e.key === 'End') n = tabs.length - 1
    if (n < 0) return
    e.preventDefault()
    selectTab(tabs[n].id.slice(4))
  })
  for (const t of document.querySelectorAll<HTMLButtonElement>('#sidebar [role=tab]'))
    t.addEventListener('click', () => selectTab(t.id.slice(4)))

  const speed = $<HTMLSelectElement>('#speed')
  speed.value = String(prefs.speed)
  speed.addEventListener('change', () => { prefs.speed = parseFloat(speed.value); savePrefs(); tts?.setSpeed(prefs.speed) })
  const live = $<HTMLSelectElement>('#live-steps')
  live.value = String(prefs.liveSteps)
  live.addEventListener('change', () => { prefs.liveSteps = +live.value; savePrefs(); if (tts) tts.liveSteps = prefs.liveSteps })
  renderSpeechOptions()
  $('#speech-structures').addEventListener('change', e => {
    prefs.speech = { ...prefs.speech, structures: (e.target as HTMLInputElement).checked }
    onSpeechChanged()
  })

  document.addEventListener('keydown', onKey)

  // settings
  $('#settings-button').addEventListener('click', openSettings)
  $('#library-settings').addEventListener('click', openSettings)
  $('#settings').addEventListener('close', () => clearInterval(pollTimer))
  $('#theme').addEventListener('change', e => { prefs.theme = (e.target as HTMLSelectElement).value; savePrefs(); applyTheme() })
  $('#flow').addEventListener('change', e => { prefs.flow = (e.target as HTMLSelectElement).value; savePrefs(); applyTheme() })
  $('#font-size').addEventListener('input', e => { prefs.fontSize = +(e.target as HTMLInputElement).value; savePrefs(); applyTheme() })
  $('#voice').addEventListener('change', e => {
    prefs.voice = (e.target as HTMLSelectElement).value
    $('#remove-voice').toggleAttribute('disabled', isBuiltin(prefs.voice))
    onVoiceChanged()
  })
  $('#bg-steps').addEventListener('change', e => { prefs.bgSteps = +(e.target as HTMLSelectElement).value; savePrefs() })

  $('#pick-wav').addEventListener('click', async () => {
    const p = await openDialog({ multiple: false, filters: [{ name: 'Áudio WAV', extensions: ['wav'] }] })
    if (typeof p === 'string') $<HTMLInputElement>('#new-voice-wav').value = p
  })
  $('#add-voice').addEventListener('click', async () => {
    const name = $<HTMLInputElement>('#new-voice-name').value.trim()
    const wavPath = $<HTMLInputElement>('#new-voice-wav').value
    const refText = $<HTMLTextAreaElement>('#new-voice-text').value
    if (!name || !wavPath) { toast('Dê um nome e escolha o WAV'); return }
    try {
      toast('Registrando voz…')
      await invoke('voice_add', { name, wavPath, refText })
      await loadConfig()
      prefs.voice = name
      renderVoices()
      onVoiceChanged()
      toast(`Voz "${name}" adicionada`)
    } catch (e) { toast(`${e}`, 6000) }
  })
  $('#remove-voice').addEventListener('click', async () => {
    const name = $<HTMLSelectElement>('#voice').value
    if (!name || isBuiltin(name)) return
    if (!confirm(`Remover a voz "${name}"?`)) return
    await invoke('voice_remove', { name })
    prefs.voice = BUILTIN_VOICES[0][0]
    await loadConfig()
    onVoiceChanged()
  })

  $('#gen-book').addEventListener('click', async () => {
    if (!view) return
    const from = view.renderer.getContents()[0]?.index ?? 0
    toast('Preparando capítulos…')
    generatingBook = true
    const total = await generateBook(view, from, voiceChoice(), config?.language ?? 'Portuguese', prefs.bgSteps,
      prefs.speech, (d: number, t: number) => setStatus(`Preparando ${d}/${t} capítulos…`))
    toast(`${total} trechos na fila de geração`)
  })
  $('#gen-stop').addEventListener('click', async () => { await invoke('tts_clear'); pending = 0; setStatus(''); toast('Geração parada') })
  $('#cache-clear').addEventListener('click', async () => {
    if (!confirm('Apagar todo o áudio gerado? Ele terá de ser gerado de novo.')) return
    await invoke('cache_clear')
    refreshServer()
  })
  $('#server-restart').addEventListener('click', restartServer)

  // drag & drop a book onto the window
  getCurrentWebview().onDragDropEvent(e => {
    if (e.payload.type === 'drop' && e.payload.paths[0]) openBook(e.payload.paths[0])
  })

  listen('server-ready', () => { serverReady = true; sounds.play('engine-ready') })
  // First start: model download progress, CPU fallback, start failures.
  listen<string>('engine-notice', e => {
    toast(e.payload, 6000)
    if (e.payload.startsWith('O motor de voz não iniciou')) sounds.play('error')
  })
}

async function boot() {
  wireUI()
  applyTheme()
  renderRecent()
  await loadConfig()
  const s = await invoke<ServerStatus>('server_status')
  serverReady = s.healthy
}

boot()
