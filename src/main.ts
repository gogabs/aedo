import './lib/foliate-js/view.js'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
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
  theme: string; flow: string; fontSize: number; sidebar: boolean; tab: string
  /** What the Left/Right arrows do in the book: turn the page or change chapter. */
  arrows: 'page' | 'chapter'
  soundOn: boolean; soundVolumes: { page: number; chapter: number; signal: number }
}
const prefs: Prefs = {
  theme: 'light', flow: 'paginated', fontSize: 100, sidebar: false, tab: 'toc', arrows: 'page',
  soundOn: true, soundVolumes: { page: 0.5, chapter: 0.5, signal: 0.5 },
  ...store.get<Partial<Prefs>>('prefs', {}),
}
// Settings of the voice reading, which was removed.
for (const k of ['speed', 'voice', 'liveSteps', 'bgSteps', 'speech']) delete (prefs as unknown as Record<string, unknown>)[k]
if (prefs.tab === 'voice') prefs.tab = 'toc'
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
    ::selection { background: ${t.hl}; }
    [tabindex="-1"]:focus { outline: 2px solid ${t.accent}; outline-offset: 3px; border-radius: 2px; }
    .aedo-bookmark { display: inline-block; width: .7em; height: 1em; margin-right: .45em; vertical-align: -.1em;
      background: ${t.accent} !important; clip-path: polygon(0 0, 100% 0, 100% 100%, 50% 72%, 0 100%); }
    .aedo-bookmark:focus { outline-offset: 2px; clip-path: none; }
  `
}

// ---------- reader state ----------
let view: FoliateView | null = null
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


    $('#library').hidden = true
    $('#reader').hidden = false
    setSidebar(prefs.sidebar)

    const last = store.get<string | null>('pos:' + path, null)
    await view.init({ lastLocation: last ?? undefined, showTextStart: !last })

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
  nav?.inject(doc, index)
  nav?.prepare(doc)
  doc.addEventListener('keydown', onKey)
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
  const bm = nav.add()
  sounds.play(bm ? 'bookmark-add' : 'limit')
  toast(bm ? `Marcador adicionado: ${bm.label}` : 'Já existe um marcador aqui')
}

/** Move keyboard focus into the book, onto the paragraph at the top of the page. */
function focusBook() {
  if (!nav) return
  if (!nav.focusedBlock()) nav.moveParagraph(1)
}

// ---------- page and chapter ----------
/** Turn the page with a page sound (a knock at the start/end of the book). */
async function turnPage(dir: 'left' | 'right') {
  if (!view) return
  const before = view.lastLocation?.cfi
  // A screen reader in focus mode follows the focus: keep it on the page.
  const hadFocus = !!nav?.focusedBlock()
  await (dir === 'left' ? view.goLeft() : view.goRight())
  if (view.lastLocation?.cfi === before) return sounds.play('limit')
  sounds.play('page')
  if (hadFocus) nav?.focusFirstVisible()
}

async function goChapter(delta: 1 | -1) {
  if (!view || !nav) return
  const sections = view.book.sections
  let i = (view.renderer.getContents()[0]?.index ?? 0) + delta
  while (i >= 0 && i < sections.length && sections[i].linear === 'no') i += delta
  if (i < 0 || i >= sections.length) return sounds.play('limit')
  sounds.play('chapter-start')
  await nav.goToSection(i, !!nav.focusedBlock())
}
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
    // Arrows keep their normal meaning on controls.
    return
  }
  if (e.ctrlKey || e.altKey || e.metaKey) return
  const chapters = prefs.arrows === 'chapter'
  switch (e.key) {
    case 'ArrowLeft': e.preventDefault(); chapters ? goChapter(-1) : turnPage('left'); break
    case 'ArrowRight': e.preventDefault(); chapters ? goChapter(1) : turnPage('right'); break
    case 'PageUp': e.preventDefault(); turnPage('left'); break
    case 'PageDown': e.preventDefault(); turnPage('right'); break
    case 'ArrowUp': e.preventDefault(); nav?.moveParagraph(-1); break
    case 'ArrowDown': e.preventDefault(); nav?.moveParagraph(1); break
    case 'm': case 'M': addBookmark(); break
  }
}

// ---------- settings dialog ----------
function openSettings() {
  $<HTMLSelectElement>('#theme').value = prefs.theme
  $<HTMLSelectElement>('#flow').value = prefs.flow
  $<HTMLInputElement>('#font-size').value = String(prefs.fontSize)
  $<HTMLSelectElement>('#arrows').value = prefs.arrows
  $<HTMLDialogElement>('#settings').showModal()
}

function wireUI() {
  $('#open-book').addEventListener('click', pickBook)
  $('#close-book').addEventListener('click', closeBook)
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

  document.addEventListener('keydown', onKey)

  // settings
  $('#settings-button').addEventListener('click', openSettings)
  $('#library-settings').addEventListener('click', openSettings)
  $('#theme').addEventListener('change', e => { prefs.theme = (e.target as HTMLSelectElement).value; savePrefs(); applyTheme() })
  $('#flow').addEventListener('change', e => { prefs.flow = (e.target as HTMLSelectElement).value; savePrefs(); applyTheme() })
  $('#font-size').addEventListener('input', e => { prefs.fontSize = +(e.target as HTMLInputElement).value; savePrefs(); applyTheme() })
  $('#arrows').addEventListener('change', e => { prefs.arrows = (e.target as HTMLSelectElement).value as Prefs['arrows']; savePrefs() })

  // drag & drop a book onto the window
  getCurrentWebview().onDragDropEvent(e => {
    if (e.payload.type === 'drop' && e.payload.paths[0]) openBook(e.payload.paths[0])
  })

}

function boot() {
  wireUI()
  applyTheme()
  renderRecent()
}

boot()
