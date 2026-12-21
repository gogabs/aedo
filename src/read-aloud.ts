// Continuous reading: extracts sentences from the displayed section, groups
// them into chunks, asks the Rust engine to synthesize each chunk (cached on
// disk), plays them in order and highlights the sentence being read. Moves to
// the next section on its own.

import { invoke, convertFileSrc } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { normalizePt } from './normalize-pt.ts'
import { extractSentences, firstSentenceAtOrAfter, DEFAULT_SPEECH, type Sentence, type SpeechOptions, type CssLoader } from './segment.ts'
import { makeChunks, sentenceAt, sentenceStart, type Chunk } from './chunk.ts'

export interface VoiceChoice {
  voice: string     // registered clone name, or ''
  instruct: string  // voice-design attributes when voice is ''
}

interface Prepared {
  sentences: Sentence[]
  chunks: (Chunk & { key: string })[]
  chunkOf: number[] // sentence index → chunk index
}

export type PlayState = 'stopped' | 'waiting' | 'playing' | 'paused'

const HIGHLIGHT = 'aedo-tts'
/** How many sections past the current one are generated in the background. */
const PREFETCH_SECTIONS = 2

async function sha(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(buf).slice(0, 20), b => b.toString(16).padStart(2, '0')).join('')
}

/** Text sent to the voice for a sentence: announcements + normalized text with formatting marks. */
export function speechOf(s: Sentence): string {
  return [s.before, normalizePt(s.speak), s.after].filter(Boolean).join(' ')
}

/** Loads a stylesheet linked from an unrendered section (paths are relative to the section). */
function cssLoader(book: FoliateBook, index: number): CssLoader | undefined {
  const section = book.sections[index]
  const b = book as FoliateBook & { loadText?(href: string): Promise<string> }
  if (!b.loadText || !section?.resolveHref) return undefined
  return href => b.loadText!(section.resolveHref!(href))
}

export async function prepare(doc: Document, voice: VoiceChoice, lang: string, opts: SpeechOptions = DEFAULT_SPEECH,
  loadCss?: CssLoader): Promise<Prepared> {
  const sentences = await extractSentences(doc, 'pt', opts, loadCss)
  const raw = makeChunks(sentences.map(s => ({ text: speechOf(s), para: s.para, standalone: s.standalone })))
  // The key covers everything that changes the audio.
  const chunks = await Promise.all(raw.map(async c => ({
    ...c, key: await sha(`v2\u0000${lang}\u0000${voice.voice}\u0000${voice.instruct}\u0000${c.text}`),
  })))
  const chunkOf: number[] = []
  chunks.forEach((c, ci) => { for (let i = c.first; i <= c.last; i++) chunkOf[i] = ci })
  return { sentences, chunks, chunkOf }
}

const toItems = (p: Prepared, from: number, voice: VoiceChoice, steps: number) =>
  p.chunks.slice(from).map(c => ({ key: c.key, text: c.text, voice: voice.voice, instruct: voice.instruct, steps }))

export class ReadAloud extends EventTarget {
  state: PlayState = 'stopped'
  speed = 1
  voice: VoiceChoice = { voice: '', instruct: '' }
  lang = 'Portuguese'
  /** Decode steps for what is about to be played (fewer = faster). */
  liveSteps = 16
  /** Silence between chapters while reading, in ms (counted after the end-of-chapter sound). */
  chapterPause = 5000
  /** Called at a chapter break, before / after the pause; resolve when the sound has played. */
  onChapterEnd: () => Promise<void> = async () => {}
  onChapterStart: () => Promise<void> = async () => {}
  /** What formatting and structure is spoken. */
  speech: SpeechOptions = DEFAULT_SPEECH

  #view: FoliateView
  #audio = new Audio()
  #run = 0
  #section = -1
  #prep: Prepared | null = null
  #idx = 0          // current sentence
  #shown = -1       // sentence currently highlighted
  #waiters = new Map<string, (path: string | null) => void>()

  constructor(view: FoliateView) {
    super()
    this.#view = view
    this.#audio.preservesPitch = true
    listen<{ key: string; path: string }>('tts-ready', e => this.#resolve(e.payload.key, e.payload.path))
    listen<{ key: string; message: string }>('tts-error', e => {
      if (this.#waiters.has(e.payload.key)) this.dispatchEvent(new Event('error'))
      this.#emitStatus(`Erro ao gerar: ${e.payload.message}`)
      this.#resolve(e.payload.key, null)
    })
  }

  get sentenceIndex() { return this.#idx }

  #setState(s: PlayState) {
    this.state = s
    this.dispatchEvent(new CustomEvent('state', { detail: s }))
  }

  #emitStatus(text: string) {
    this.dispatchEvent(new CustomEvent('status', { detail: text }))
  }

  #resolve(key: string, path: string | null) {
    const w = this.#waiters.get(key)
    if (w) { this.#waiters.delete(key); w(path) }
  }

  /** Call when the view loads a section, so a stale preparation is dropped. */
  onSectionLoad(index: number) {
    if (index !== this.#section && this.state === 'stopped') {
      this.#prep = null
      this.#section = -1
    }
  }

  #current(): { index: number; doc: Document } | undefined {
    return this.#view.renderer.getContents()[0]
  }

  async #prepareCurrent(): Promise<boolean> {
    const c = this.#current()
    if (!c) return false
    if (c.index !== this.#section || !this.#prep) {
      this.#prep = await prepare(c.doc, this.voice, this.lang, this.speech)
      this.#section = c.index
      this.#idx = 0
    }
    return true
  }

  #isVisible(r: Range | undefined): boolean {
    const visible = this.#view.lastLocation?.range
    if (!visible || !r) return false
    try {
      return visible.comparePoint(r.startContainer, r.startOffset) === 0 &&
        visible.comparePoint(r.endContainer, r.endOffset) === 0
    } catch { return false }
  }

  async play() {
    if (this.state === 'playing' || this.state === 'waiting') return
    const resuming = this.state === 'paused' && this.#prep && this.#current()?.index === this.#section &&
      this.#isVisible(this.#prep.sentences[this.#idx]?.range)
    if (!(await this.#prepareCurrent())) return
    if (!resuming) this.#idx = firstSentenceAtOrAfter(this.#prep!.sentences, this.#view.lastLocation?.range)
    this.#start()
  }

  /** Start reading from a specific sentence of the displayed section. */
  /** Start reading at the first sentence inside an element (a focused paragraph). */
  async playFromElement(el: Element) {
    if (!(await this.#prepareCurrent())) return
    const i = this.#prep!.sentences.findIndex(s => {
      try { return s.range.intersectsNode(el) } catch { return false }
    })
    if (i < 0) return this.play()
    this.#idx = i
    this.#start()
  }

  /** Element of the sentence being read (highlighted), if any. */
  get currentElement(): Element | null {
    const s = this.#prep?.sentences[this.#shown]
    if (!s) return null
    const n = s.range.startContainer
    return n.nodeType === Node.ELEMENT_NODE && s.range.startOffset < n.childNodes.length
      ? n.childNodes[s.range.startOffset] as Element : n.parentElement
  }

  async playFrom(doc: Document, point: { node: Node; offset: number }) {
    if (!(await this.#prepareCurrent())) return
    const i = this.#prep!.sentences.findIndex(s => s.range.startContainer.ownerDocument === doc &&
      s.range.comparePoint(point.node, point.offset) === 0)
    if (i < 0) return
    this.#idx = i
    this.#start()
  }

  pause() {
    if (this.state === 'stopped') return
    this.#run++
    this.#audio.pause()
    this.#setState('paused')
  }

  stop() {
    this.#run++
    this.#audio.pause()
    this.#clearHighlight()
    this.#setState('stopped')
  }

  toggle() {
    if (this.state === 'playing' || this.state === 'waiting') this.pause()
    else this.play()
  }

  skip(delta: number) {
    if (!this.#prep) return
    // While a chunk plays, #idx lags behind the highlight; skip from what the listener sees.
    const from = this.#shown >= 0 ? this.#shown : this.#idx
    this.#idx = Math.max(0, Math.min(this.#prep.sentences.length - 1, from + delta))
    if (this.state === 'playing' || this.state === 'waiting') this.#start()
    else this.#highlight(this.#idx)
  }

  setSpeed(v: number) {
    this.speed = v
    this.#audio.playbackRate = v
  }

  /** Voice changed: cached audio for the old voice no longer applies. */
  setVoice(v: VoiceChoice) {
    this.voice = v
    this.#reconfigure()
  }

  /** What is announced changed: the spoken text, and so the cached audio, changes. */
  setSpeech(opts: SpeechOptions) {
    this.speech = opts
    this.#reconfigure()
  }

  #reconfigure() {
    const wasPlaying = this.state === 'playing' || this.state === 'waiting'
    const idx = this.#shown >= 0 ? this.#shown : this.#idx
    this.#run++
    this.#audio.pause()
    this.#prep = null
    this.#section = -1
    // Drop what was queued for the old voice.
    invoke('tts_clear').then(() => {
      if (wasPlaying) this.#prepareCurrent().then(() => { this.#idx = idx; this.#start() })
      else this.prepareAhead()
    })
  }

  #start() {
    this.#run++
    this.#audio.pause()
    this.#enqueueAhead()
    this.#loop(this.#run)
  }

  #enqueueAhead() {
    const p = this.#prep
    if (!p) return
    invoke('tts_enqueue', { items: toItems(p, p.chunkOf[this.#idx] ?? 0, this.voice, this.liveSteps), front: true })
    // The following sections go right after, so chapter transitions don't stall.
    this.#prefetchAfter(this.#section)
  }

  /** Background generation from the visible page through the next sections (called when a book opens). */
  async prepareAhead() {
    if (!(await this.#prepareCurrent())) return
    const p = this.#prep!
    const from = p.chunkOf[firstSentenceAtOrAfter(p.sentences, this.#view.lastLocation?.range)] ?? 0
    await invoke('tts_enqueue', { items: toItems(p, from, this.voice, this.liveSteps), front: false })
    await this.#prefetchAfter(this.#section)
  }

  async #prefetchAfter(section: number, count = PREFETCH_SECTIONS) {
    let index: number | undefined = section
    for (let n = 0; n < count; n++) {
      index = this.#nextSectionIndex(index)
      if (index === undefined) return
      const doc = await this.#view.book.sections[index]?.createDocument?.()
      if (!doc) continue
      const p = await prepare(doc, this.voice, this.lang, this.speech, cssLoader(this.#view.book, index))
      await invoke('tts_enqueue', { items: toItems(p, 0, this.voice, this.liveSteps), front: false })
    }
  }

  #nextSectionIndex(from: number): number | undefined {
    const sections = this.#view.book.sections
    for (let i = from + 1; i < sections.length; i++) if (sections[i].linear !== 'no') return i
  }

  async #waitReady(key: string): Promise<string | null> {
    const register = new Promise<string | null>(res => this.#waiters.set(key, res))
    const [found] = await invoke<(string | null)[]>('tts_lookup', { keys: [key] })
    if (found) { this.#waiters.delete(key); return found }
    return register
  }

  /** Plays a chunk from the given sentence, moving the highlight as it goes. */
  #playChunk(path: string, chunk: Chunk, fromSentence: number, run: number): Promise<void> {
    return new Promise(resolve => {
      const a = this.#audio
      const done = () => {
        a.onended = a.onerror = a.onpause = a.ontimeupdate = a.onloadedmetadata = a.onplaying = null
        resolve()
      }
      a.onended = done
      a.onerror = done
      a.onpause = () => { if (run !== this.#run) done() }
      a.ontimeupdate = () => {
        if (run !== this.#run || !a.duration) return
        const i = sentenceAt(chunk, a.currentTime / a.duration)
        if (i !== this.#shown) this.#highlight(i)
      }
      a.onloadedmetadata = () => {
        const f = sentenceStart(chunk, fromSentence)
        if (f > 0 && a.duration) a.currentTime = f * a.duration
      }
      a.src = convertFileSrc(path)
      a.playbackRate = this.speed
      a.onplaying = () => { a.onplaying = null; if (run === this.#run) this.dispatchEvent(new Event('speaking')) }
      a.play().catch(done)
    })
  }

  async #goToSection(index: number): Promise<boolean> {
    const loaded = new Promise<void>(res => {
      const h = (e: Event) => {
        if ((e as CustomEvent).detail.index === index) { this.#view.removeEventListener('load', h); res() }
      }
      this.#view.addEventListener('load', h)
    })
    await this.#view.renderer.goTo({ index })
    await Promise.race([loaded, new Promise(r => setTimeout(r, 3000))])
    return this.#current()?.index === index
  }

  async #loop(run: number) {
    while (run === this.#run) {
      const p = this.#prep
      if (!p) return
      if (this.#idx >= p.sentences.length) {
        const next = this.#nextSectionIndex(this.#section)
        if (next === undefined) { this.stop(); this.dispatchEvent(new Event('end')); this.#emitStatus('Fim do livro'); return }
        this.#clearHighlight()
        // Chapter break: end-of-chapter sound, a silence, start-of-chapter sound.
        await this.onChapterEnd()
        const ended = performance.now()
        if (run !== this.#run) return
        if (!(await this.#goToSection(next)) || run !== this.#run) return
        this.#prep = null
        await this.#prepareCurrent()
        if (run !== this.#run) return
        this.#enqueueAhead()
        const rest = this.chapterPause - (performance.now() - ended)
        if (rest > 0) await new Promise(r => setTimeout(r, rest))
        if (run !== this.#run) return
        await this.onChapterStart()
        if (run !== this.#run) return
        continue
      }
      const chunk = p.chunks[p.chunkOf[this.#idx]]
      this.#highlight(this.#idx)
      this.#setState('waiting')
      const path = await this.#waitReady(chunk.key)
      if (run !== this.#run) return
      if (path) {
        this.#setState('playing')
        await this.#playChunk(path, chunk, this.#idx, run)
        if (run !== this.#run) return
      }
      this.#idx = chunk.last + 1
    }
  }

  #highlight(i: number) {
    const s = this.#prep?.sentences[i]
    if (!s) return
    this.#shown = i
    const doc = s.range.startContainer.ownerDocument!
    const win = doc.defaultView as (Window & typeof globalThis) | null
    if (win?.CSS && 'highlights' in win.CSS) {
      win.CSS.highlights.set(HIGHLIGHT, new win.Highlight(s.range))
    }
    if (!this.#isVisible(s.range)) {
      this.#view.renderer.scrollToAnchor(s.range).catch?.(() => {})
      // The reading turned the page by itself.
      if (this.state === 'playing' || this.state === 'waiting') this.dispatchEvent(new Event('page'))
    }
    this.dispatchEvent(new CustomEvent('sentence', { detail: { index: i, total: this.#prep!.sentences.length } }))
  }

  #clearHighlight() {
    this.#shown = -1
    const c = this.#current()
    const win = c?.doc.defaultView as (Window & typeof globalThis) | null
    if (win?.CSS && 'highlights' in win.CSS) win.CSS.highlights.delete(HIGHLIGHT)
  }
}

/** Queue audio generation for the whole book from a section onwards (background, ElevenReader-style). */
export async function generateBook(view: FoliateView, from: number, voice: VoiceChoice, lang: string, steps: number, speech: SpeechOptions,
  onProgress: (done: number, total: number) => void): Promise<number> {
  let total = 0
  const sections = view.book.sections
  for (let i = from; i < sections.length; i++) {
    if (sections[i].linear === 'no') continue
    const doc = await sections[i].createDocument?.()
    if (!doc) continue
    const p = await prepare(doc, voice, lang, speech, cssLoader(view.book, i))
    total += p.chunks.length
    await invoke('tts_enqueue', { items: toItems(p, 0, voice, steps), front: false })
    onProgress(i - from + 1, sections.length - from)
  }
  return total
}
