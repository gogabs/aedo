// Splits a section document into sentences, each with a DOM Range, so
// playback can highlight exactly what is being read. Also produces the text
// to speak, which carries the book's semantics: inline formatting
// ("riscado … fim de riscado") and structures (tables, lists, quotes, images).

import { numberToWords } from './normalize-pt.ts'

export interface Sentence {
  /** Text as it appears in the book. */
  text: string
  /** Text to send to the voice (before normalization), with inline formatting announced. */
  speak: string
  /** Announcements spoken before / after the sentence (already in words). */
  before: string
  after: string
  range: Range
  /** Index of the paragraph (block) the sentence belongs to. */
  para: number
  /** Heading or other standalone line that should not be merged with neighbours. */
  standalone: boolean
}

export type Format = 'riscado' | 'negrito' | 'itálico' | 'marcado' | 'sublinhado'
export const FORMATS: Format[] = ['riscado', 'negrito', 'itálico', 'marcado', 'sublinhado']

export interface SpeechOptions {
  /** Inline formats announced as "X … fim de X". */
  formats: Format[]
  /** Announce tables, lists, quotes, figures and images. */
  structures: boolean
}
export const DEFAULT_SPEECH: SpeechOptions = { formats: [...FORMATS], structures: true }

const BLOCK_SELECTOR = 'p,li,h1,h2,h3,h4,h5,h6,blockquote,dd,dt,td,th,figcaption,pre,caption,div,section,article,body'

const SKIP_SELECTOR = [
  'script', 'style', 'noscript', 'rt', 'rp', 'math', 'template',
  '[hidden]', '[aria-hidden="true"]',
  'aside[*|type~="footnote"]', 'aside[*|type~="endnote"]', 'aside[*|type~="note"]', 'aside[*|type~="rearnote"]',
  'a[*|type~="noteref"]', 'sup a[href]', 'a[href] > sup',
  '[*|type~="pagebreak"]', '[role="doc-pagebreak"]', '[role="doc-noteref"]',
  '[data-aedo]',
].join(',')

const FORMAT_TAGS: Record<string, Format> = {
  s: 'riscado', strike: 'riscado', del: 'riscado',
  b: 'negrito', strong: 'negrito',
  i: 'itálico', em: 'itálico', cite: 'itálico', dfn: 'itálico', var: 'itálico',
  mark: 'marcado',
  u: 'sublinhado', ins: 'sublinhado',
}

/** Abbreviations that end with a dot but do not end a sentence. */
const NON_TERMINAL = /(?:^|\s)(Sr|Sra|Srta|Srs|Dr|Dra|Prof|Profa|Exmo|Exma|Sto|Sta|Av|S|D|V|Exa|p|pp|pág|págs|cap|vol|ed|n|nº|etc|ex|séc|Mr|Mrs|Ms|St|Jr)\.$/i

interface Piece { node: Text; start: number; end: number; fmt: Format[] }
interface Mark { offset: number; text: string; end: boolean }
interface Para {
  block: Element | null
  text: string
  pieces: Piece[]
  marks: Mark[]
  before: string[]
  after: string[]
  /** Image / separator: spoken text and the element to highlight. */
  special?: { speak: string; el: Element }
}

// ---------- formatting from the book's CSS ----------

/** Selectors (from the book's stylesheets) that give an element a format. */
type FormatRules = [string, Format][]
const cssCache = new Map<string, Promise<FormatRules>>()

function formatsOfStyle(style: CSSStyleDeclaration | { getPropertyValue(p: string): string }): Format[] {
  const out: Format[] = []
  const deco = `${style.getPropertyValue('text-decoration')} ${style.getPropertyValue('text-decoration-line')}`
  if (/line-through/.test(deco)) out.push('riscado')
  if (/underline/.test(deco)) out.push('sublinhado')
  if (/^(bold|bolder|[6-9]00)$/.test(style.getPropertyValue('font-weight').trim())) out.push('negrito')
  if (/italic|oblique/.test(style.getPropertyValue('font-style'))) out.push('itálico')
  return out
}

function rulesFromCSS(text: string): FormatRules {
  const sheet = new CSSStyleSheet()
  try { sheet.replaceSync(text.replace(/@import[^;]+;/g, '')) } catch { return [] }
  const out: FormatRules = []
  const walk = (rules: CSSRuleList) => {
    for (const r of Array.from(rules)) {
      if (r instanceof CSSStyleRule) {
        for (const f of formatsOfStyle(r.style)) out.push([r.selectorText, f])
      } else if ('cssRules' in r && (r as CSSGroupingRule).cssRules) walk((r as CSSGroupingRule).cssRules)
    }
  }
  walk(sheet.cssRules)
  return out
}

/** Format rules of a document, read from its CSS text (same result for rendered and unrendered documents). */
export type CssLoader = (href: string) => Promise<string>

async function bookFormatRules(doc: Document, loadCss?: CssLoader): Promise<FormatRules> {
  const sources: Promise<FormatRules>[] = []
  for (const el of Array.from(doc.querySelectorAll('style, link[rel~="stylesheet"][href]'))) {
    if (el.localName === 'style') {
      if (el.id?.startsWith('foliate') || el.hasAttribute('data-aedo')) continue
      sources.push(Promise.resolve(rulesFromCSS(el.textContent ?? '')))
    } else {
      // Rendered sections link their CSS as blob: URLs; unrendered ones keep the
      // book-relative path, which only the book itself can load.
      const href = el.getAttribute('href')!
      const blob = /^(blob|data):/.test(href)
      if (!blob && !loadCss) continue
      let p = cssCache.get(href)
      if (!p) {
        const text = blob ? fetch(href).then(r => r.ok ? r.text() : '') : loadCss!(href)
        p = text.then(rulesFromCSS).catch(() => [])
        if (blob) cssCache.set(href, p)
      }
      sources.push(p)
    }
  }
  return (await Promise.all(sources)).flat()
}

function formatsOf(el: Element | null, block: Element | null, rules: FormatRules): Format[] {
  const out = new Set<Format>()
  for (let e = el; e; e = e.parentElement) {
    const tag = FORMAT_TAGS[e.localName]
    if (tag) out.add(tag)
    const inline = e.getAttribute('style')
    if (inline) {
      const decl = { getPropertyValue: (p: string) => inline.match(new RegExp(`(?:^|;)\\s*${p}\\s*:\\s*([^;]+)`, 'i'))?.[1] ?? '' }
      for (const f of formatsOfStyle(decl)) out.add(f)
    }
    for (const [sel, f] of rules) {
      if (out.has(f)) continue
      try { if (e.matches(sel)) out.add(f) } catch { /* selector not supported */ }
    }
    if (e === block) break
  }
  // Links are underlined by default; a whole heading in bold is just the heading style.
  if (el?.closest('a[href]')) out.delete('sublinhado')
  if (block && /^h[1-6]$/.test(block.localName)) out.delete('negrito')
  return [...out]
}

// ---------- structures ----------

function count(n: number, one: string, many: string, fem = false) {
  return `${numberToWords(n, fem)} ${n === 1 ? one : many}`
}

/** Containers whose start and end are announced, outermost first. */
function containersOf(el: Element | null): Element[] {
  const out: Element[] = []
  for (let e = el; e; e = e.parentElement) {
    if (/^(table|ul|ol|blockquote|figure|aside|pre)$/.test(e.localName)) out.unshift(e)
  }
  return out
}

function announceStart(c: Element): string {
  switch (c.localName) {
    case 'table': {
      const rows = c.querySelectorAll(':scope > tr, :scope > * > tr')
      const cols = Math.max(0, ...Array.from(rows, r => Array.from(r.children)
        .reduce((n, cell) => n + (parseInt(cell.getAttribute('colspan') ?? '1', 10) || 1), 0)))
      return `Tabela com ${count(rows.length, 'linha', 'linhas', true)} e ${count(cols, 'coluna', 'colunas', true)}.`
    }
    case 'ul': case 'ol':
      return `Lista com ${count(c.querySelectorAll(':scope > li').length, 'item', 'itens')}.`
    case 'blockquote': return 'Citação.'
    case 'figure': return 'Figura.'
    case 'aside': return 'Quadro.'
    case 'pre': return 'Bloco de código.'
  }
  return ''
}

function announceEnd(c: Element): string {
  return ({ table: 'Fim da tabela.', ul: 'Fim da lista.', ol: 'Fim da lista.', blockquote: 'Fim da citação.',
    figure: 'Fim da figura.', aside: 'Fim do quadro.', pre: 'Fim do código.' } as Record<string, string>)[c.localName] ?? ''
}

function imageText(el: Element): string {
  const alt = (el.getAttribute('alt') ?? el.getAttribute('aria-label') ?? el.querySelector('title')?.textContent ?? '').trim()
  return alt ? `Imagem: ${alt.replace(/[.!?]*$/, '')}.` : 'Imagem sem descrição.'
}

// ---------- paragraphs ----------

function isSkipped(el: Element | null): boolean {
  try { return !!el?.closest(SKIP_SELECTOR) } catch { return false }
}

function hasReadableText(s: string): boolean {
  return /[\p{L}\p{N}]/u.test(s)
}

const isImage = (el: Element) => el.localName === 'img' || el.localName === 'image' && !el.closest('svg')?.parentElement?.closest('svg') ||
  (el.localName === 'svg' && !!el.querySelector('image')) || el.getAttribute('role') === 'img'

/** Collect paragraphs: runs of text nodes that share the same nearest block ancestor, plus images and separators. */
function collectParagraphs(doc: Document, rules: FormatRules, opts: SpeechOptions): Para[] {
  const body = doc.body ?? doc.documentElement
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: n => {
      if (n.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT
      const el = n as Element
      if (isSkipped(el)) return NodeFilter.FILTER_REJECT
      if (el.localName === 'svg') return el.querySelector('image') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT
      return NodeFilter.FILTER_ACCEPT
    },
  })
  const paragraphs: Para[] = []
  let current: Para | null = null
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === Node.ELEMENT_NODE) {
      const el = n as Element
      const img = isImage(el) && el.localName !== 'image'
      if (opts.structures && (img || el.localName === 'hr')) {
        const block = el.parentElement?.closest(BLOCK_SELECTOR) ?? null
        paragraphs.push({ block, text: '', pieces: [], marks: [], before: [], after: [],
          special: { speak: img ? imageText(el) : 'Separador.', el } })
        current = null
        // An svg image has no readable children
        if (el.localName === 'svg') walker.currentNode = el.lastChild ?? el
      }
      continue
    }
    const node = n as Text
    const parent = node.parentElement
    if (!node.data || isSkipped(parent)) continue
    const block = parent?.closest(BLOCK_SELECTOR) ?? null
    if (!current || current.block !== block) {
      current = { block, text: '', pieces: [], marks: [], before: [], after: [] }
      paragraphs.push(current)
    }
    const start = current.text.length
    current.text += node.data
    const fmt = opts.formats.length && /\S/.test(node.data)
      ? formatsOf(parent, block, rules).filter(f => opts.formats.includes(f)) : []
    current.pieces.push({ node, start, end: current.text.length, fmt })
  }
  const kept = paragraphs.filter(p => p.special || hasReadableText(p.text))

  for (const p of kept) {
    // Inline formatting transitions → spoken marks.
    let active: Format[] = []
    for (const piece of p.pieces) {
      if (!/\S/.test(piece.node.data)) continue // whitespace keeps the current state
      for (const f of active) if (!piece.fmt.includes(f)) p.marks.push({ offset: piece.start, text: `fim de ${f}`, end: true })
      for (const f of piece.fmt) if (!active.includes(f)) p.marks.push({ offset: piece.start, text: f, end: false })
      active = piece.fmt
    }
    for (const f of active) p.marks.push({ offset: p.text.length, text: `fim de ${f}`, end: true })
  }

  if (opts.structures) {
    let open: Element[] = []
    kept.forEach((p, i) => {
      const now = containersOf(p.special?.el ?? p.block)
      const leaving = open.filter(c => !now.includes(c)).reverse()
      if (i > 0) kept[i - 1].after.push(...leaving.map(announceEnd))
      p.before.push(...now.filter(c => !open.includes(c)).map(announceStart))
      if (p.block?.localName === 'figcaption') p.before.push('Legenda:')
      open = now
    })
    if (kept.length) kept[kept.length - 1].after.push(...open.reverse().map(announceEnd))
  }
  return kept
}

function locate(pieces: Piece[], offset: number, preferEnd: boolean): [Text, number] {
  for (const p of pieces) {
    if (offset < p.end || (preferEnd && offset === p.end)) return [p.node, Math.max(0, offset - p.start)]
  }
  const last = pieces[pieces.length - 1]
  return [last.node, last.node.data.length]
}

const segmenterCache = new Map<string, Intl.Segmenter>()
function getSegmenter(lang: string) {
  let s = segmenterCache.get(lang)
  if (!s) segmenterCache.set(lang, s = new Intl.Segmenter(lang, { granularity: 'sentence' }))
  return s
}

/** Split long sentences at ; or : so each TTS request stays reasonably short. */
function splitLong(text: string, start: number, max = 400): [number, number][] {
  if (text.length <= max) return [[start, start + text.length]]
  const out: [number, number][] = []
  let from = 0
  const re = /[;:]\s+|,\s+(?=\S)/g
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const cut = m.index + m[0].length
    if (cut - from >= max * 0.6 && text.length - cut > 40) {
      out.push([start + from, start + cut])
      from = cut
    }
  }
  out.push([start + from, start + text.length])
  return out
}

/** Paragraph text from s to e with the formatting marks that belong to it inserted. */
function withMarks(para: Para, s: number, e: number, marks: Mark[]): string {
  let out = ''
  let pos = s
  for (const m of [...marks].sort((a, b) => a.offset - b.offset || Number(b.end) - Number(a.end))) {
    const at = Math.min(Math.max(m.offset, s), e)
    out += para.text.slice(pos, at) + ` ${m.text} `
    pos = at
  }
  return (out + para.text.slice(pos, e)).replace(/\s+/g, ' ').trim()
}

export async function extractSentences(doc: Document, lang = 'pt', opts: SpeechOptions = DEFAULT_SPEECH,
  loadCss?: CssLoader): Promise<Sentence[]> {
  const rules = opts.formats.length ? await bookFormatRules(doc, loadCss) : []
  const segmenter = getSegmenter(lang)
  const sentences: Sentence[] = []
  const paragraphs = collectParagraphs(doc, rules, opts)
  for (const [paraIndex, para] of paragraphs.entries()) {
    if (para.special) {
      const range = doc.createRange()
      range.selectNode(para.special.el)
      sentences.push({ text: '', speak: para.special.speak, before: para.before.join(' '), after: para.after.join(' '),
        range, para: paraIndex, standalone: true })
      continue
    }
    const inCell = !!para.block?.closest('td,th,li,dt,dd')
    const unpunctuated = !/[.!?…:;,"'»”)]\s*$/.test(para.text.trim())
    const standalone = !!para.block?.closest('h1,h2,h3,h4,h5,h6,figcaption,caption') ||
      // A short line without final punctuation reads like a title or epigraph line
      // (but table cells and list items are read together).
      (!inCell && para.text.trim().length < 60 && unpunctuated)
    const spans: [number, number][] = []
    for (const seg of segmenter.segment(para.text)) {
      const raw = seg.segment
      const lead = raw.length - raw.trimStart().length
      const trimmed = raw.trim()
      if (!trimmed) continue
      const s = seg.index + lead
      const e = s + trimmed.length
      const prev = spans[spans.length - 1]
      // Merge with previous when it ended in an abbreviation or this piece is tiny.
      if (prev) {
        const prevText = para.text.slice(prev[0], prev[1])
        if (NON_TERMINAL.test(prevText) || !hasReadableText(trimmed)) { prev[1] = e; continue }
      }
      spans.push([s, e])
    }
    const pieces: [number, number][] = spans.flatMap(([s0, e0]) => splitLong(para.text.slice(s0, e0), s0))
      .filter(([s, e]) => hasReadableText(para.text.slice(s, e)))
    // Each mark goes to one sentence: starts to the sentence they open, ends to the one they close.
    const owned: Mark[][] = pieces.map(() => [])
    for (const m of para.marks) {
      let i = m.end
        ? pieces.findLastIndex(([s]) => s < m.offset)
        : pieces.findIndex(([, e]) => m.offset < e)
      if (i < 0) i = m.end ? 0 : pieces.length - 1
      owned[i].push(m)
    }
    pieces.forEach(([s, e], k) => {
      const range = doc.createRange()
      const [sn, so] = locate(para.pieces, s, false)
      const [en, eo] = locate(para.pieces, e, true)
      range.setStart(sn, so)
      range.setEnd(en, eo)
      sentences.push({
        text: para.text.slice(s, e).replace(/\s+/g, ' ').trim(),
        // A final dot after titles, cells and list items gives the voice a pause.
        speak: withMarks(para, s, e, owned[k]) + (k === pieces.length - 1 && unpunctuated ? '.' : ''),
        before: k === 0 ? para.before.join(' ') : '',
        after: k === pieces.length - 1 ? para.after.join(' ') : '',
        range, para: paraIndex, standalone,
      })
    })
  }
  return sentences
}

/** Index of the first sentence that starts at or after the given range (e.g. the visible page). */
export function firstSentenceAtOrAfter(sentences: Sentence[], visible: Range | undefined): number {
  if (!visible) return 0
  try {
    // First sentence whose end lies inside or after the visible range: it is
    // at least partly on screen (it may have started on the previous page).
    const i = sentences.findIndex(({ range: r }) =>
      visible.comparePoint(r.endContainer, r.endOffset) >= 0 &&
      !(r.endContainer === visible.startContainer && r.endOffset === visible.startOffset))
    return Math.max(0, i)
  } catch { return 0 }
}

/** Nearest readable block (paragraph, heading, list item, image...) containing a node. */
export function blockOf(node: Node): Element | null {
  const el = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
  if (el && (isImage(el) || el.localName === 'hr')) return el
  return el?.closest(BLOCK_SELECTOR) ?? null
}

/** Readable blocks of a document in order, for paragraph-by-paragraph navigation. */
export function readableBlocks(doc: Document): Element[] {
  const out: Element[] = []
  for (const p of collectParagraphs(doc, [], { formats: [], structures: true })) {
    const el = p.special?.el ?? p.block
    if (el && out[out.length - 1] !== el) out.push(el)
  }
  return out
}
