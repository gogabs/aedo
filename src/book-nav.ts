// Keyboard navigation inside the book (paragraph by paragraph) and bookmarks.
// Bookmarks are real, focusable elements injected into the book's HTML, so
// keyboard and screen reader focus can be moved to them. They carry
// data-aedo, which the CFI code ignores, so saved positions stay valid.

import { blockOf, readableBlocks } from './blocks.ts'

export interface Bookmark {
  id: string
  cfi: string
  /** Start of the paragraph's text. */
  label: string
  /** Chapter title at the time it was added. */
  chapter: string
  created: number
}

const blockCache = new WeakMap<Document, Element[]>()
function blocks(doc: Document): Element[] {
  let b = blockCache.get(doc)
  if (!b) blockCache.set(doc, b = readableBlocks(doc))
  return b
}

// A focused paragraph is announced by screen readers as "<text> paragraph".
// While it has focus it gets role="cell": NVDA and others read a focused cell's
// text without naming the role, and browsers keep the role outside a table.
// Headings, list items, quotes and images keep their own roles, which are useful.
const QUIET = new Set(['p', 'div', 'section', 'article', 'dd', 'dt', 'pre', 'figcaption', 'caption', 'body', 'span'])
function quiet(el: Element | null) {
  if (!el || el.hasAttribute('role') || !QUIET.has(el.localName) || el.hasAttribute('data-aedo')) return
  el.setAttribute('role', 'cell')
  el.setAttribute('data-aedo-quiet', '')
}
function unquiet(el: Element | null) {
  if (!el?.hasAttribute('data-aedo-quiet')) return
  el.removeAttribute('role')
  el.removeAttribute('data-aedo-quiet')
}

function excerpt(el: Element): string {
  const text = (el.localName === 'img' ? `Imagem: ${el.getAttribute('alt') ?? ''}` : el.textContent ?? '')
    .replace(/\s+/g, ' ').trim()
  return text.length > 90 ? text.slice(0, 88).trimEnd() + '…' : text
}

export class BookNav {
  #view: FoliateView
  #key: string
  marks: Bookmark[]
  onChange: () => void = () => {}
  /** Navigation feedback: crossed a chapter, hit the start/end, reached a bookmarked paragraph. */
  onSound: (name: 'chapter' | 'limit' | 'bookmark-hit') => void = () => {}

  constructor(view: FoliateView, bookPath: string) {
    this.#view = view
    this.#key = 'aedo:marks:' + bookPath
    try { this.marks = JSON.parse(localStorage.getItem(this.#key) ?? '[]') } catch { this.marks = [] }
  }

  #save() {
    localStorage.setItem(this.#key, JSON.stringify(this.marks))
    this.onChange()
  }

  #current() {
    return this.#view.renderer.getContents()[0] as { index: number; doc: Document } | undefined
  }

  /** The paragraph the keyboard focus is on, if focus is inside the book. */
  focusedBlock(): Element | null {
    const c = this.#current()
    let el = c?.doc.activeElement ?? null
    if (!c || !el || el === c.doc.body) return null
    if (el.hasAttribute('data-aedo')) el = el.nextElementSibling && blocks(c.doc).includes(el.nextElementSibling)
      ? el.nextElementSibling : el.parentElement
    const list = blocks(c.doc)
    return list.find(b => b === el) ?? list.find(b => b.contains(el!) || el!.contains(b)) ?? null
  }

  #firstVisible(doc: Document): number {
    const list = blocks(doc)
    const r = this.#view.lastLocation?.range
    if (!r) return 0
    const i = list.findIndex(b => { try { return r.intersectsNode(b) } catch { return false } })
    return Math.max(0, i)
  }

  focusElement(el: Element) {
    if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1')
    quiet(el)
    ;(el as HTMLElement).focus()
  }

  /** Make a chapter's paragraphs focusable, so a screen reader switching from
   *  browse to focus mode lands on the paragraph it was reading, not the document. */
  prepare(doc: Document) {
    for (const b of blocks(doc)) if (!b.hasAttribute('tabindex')) b.setAttribute('tabindex', '-1')
    doc.addEventListener('focusin', e => quiet(e.target as Element))
    doc.addEventListener('focusout', e => unquiet(e.target as Element))
  }

  /** Focus the paragraph at the top of the current page. */
  focusFirstVisible() {
    const c = this.#current()
    if (!c) return
    const list = blocks(c.doc)
    if (list.length) this.#focusBlock(list[this.#firstVisible(c.doc)])
  }

  /** Go to a chapter and, if `focus`, put focus on its first paragraph. */
  async goToSection(index: number, focus: boolean) {
    const loaded = this.#waitLoad(index)
    await this.#view.renderer.goTo({ index })
    await loaded
    if (!focus) return
    const n = this.#current()
    const nl = n && blocks(n.doc)
    if (nl?.length) this.#focusBlock(nl[0])
  }

  #focusBlock(el: Element) {
    const marked = el.querySelector(':scope > .aedo-bookmark') || el.previousElementSibling?.classList.contains('aedo-bookmark')
    if (marked) this.onSound('bookmark-hit')
    this.focusElement(el)
  }

  async #waitLoad(index: number) {
    await new Promise<void>(res => {
      const h = (e: Event) => {
        if ((e as CustomEvent).detail.index === index) { this.#view.removeEventListener('load', h); res() }
      }
      this.#view.addEventListener('load', h)
      setTimeout(() => { this.#view.removeEventListener('load', h); res() }, 3000)
    })
  }

  /** Move focus one paragraph forward or back, crossing into the next/previous chapter. */
  async moveParagraph(delta: 1 | -1) {
    const c = this.#current()
    if (!c) return
    const list = blocks(c.doc)
    const focused = this.focusedBlock()
    // From a bookmark, Down goes into the paragraph it marks.
    const onMark = !!c.doc.activeElement?.hasAttribute('data-aedo')
    // First press focuses the paragraph at the top of the page.
    const target = focused ? list.indexOf(focused) + (onMark && delta > 0 ? 0 : delta) : this.#firstVisible(c.doc)
    if (target >= 0 && target < list.length) return this.#focusBlock(list[target])
    const sections = this.#view.book.sections
    let next = c.index + delta
    while (next >= 0 && next < sections.length && sections[next].linear === 'no') next += delta
    if (next < 0 || next >= sections.length) return this.onSound('limit')
    this.onSound('chapter')
    await this.goToSection(next, false)
    const n = this.#current()
    if (!n) return
    const nl = blocks(n.doc)
    if (nl.length) this.#focusBlock(delta > 0 ? nl[0] : nl[nl.length - 1])
  }

  // ---------- bookmarks ----------

  /** Bookmark the focused paragraph, else the one at the top of the page. */
  add(): Bookmark | null {
    const c = this.#current()
    if (!c) return null
    const el = this.focusedBlock() ?? blocks(c.doc)[this.#firstVisible(c.doc)]
    if (!el) return null
    const range = c.doc.createRange()
    const walker = c.doc.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let text: Node | null
    while ((text = walker.nextNode()) && (text.parentElement?.closest('[data-aedo]') || !text.nodeValue?.trim())) { /* skip */ }
    if (text) range.setStart(text, 0)
    else range.setStartBefore(el)
    range.collapse(true)
    const bm: Bookmark = {
      id: Math.random().toString(36).slice(2, 10),
      cfi: this.#view.getCFI(c.index, range),
      label: excerpt(el) || 'Sem texto',
      chapter: this.#view.lastLocation?.tocItem?.label?.trim() ?? '',
      created: Date.now(),
    }
    if (this.marks.some(m => m.cfi === bm.cfi)) return null
    this.marks.push(bm)
    this.#sortByPosition()
    this.#save()
    this.inject(c.doc, c.index)
    return bm
  }

  remove(id: string) {
    this.marks = this.marks.filter(m => m.id !== id)
    this.#save()
    const c = this.#current()
    if (c) this.inject(c.doc, c.index)
  }

  #sortByPosition() {
    const pos = (m: Bookmark) => this.#view.resolveNavigation(m.cfi)?.index ?? 0
    this.marks.sort((a, b) => pos(a) - pos(b) || a.cfi.localeCompare(b.cfi, undefined, { numeric: true }))
  }

  /** Put the bookmark elements of this section into its document. */
  inject(doc: Document, index: number) {
    for (const old of Array.from(doc.querySelectorAll('.aedo-bookmark'))) old.remove()
    for (const m of this.marks) {
      const r = this.#view.resolveNavigation(m.cfi)
      if (!r || r.index !== index || !r.anchor) continue
      let node: Node | null = null
      try {
        const a = r.anchor(doc)
        // The range comes from the book's iframe, so `instanceof Range` would be false.
        node = 'startContainer' in a ? a.startContainer : a
      } catch { continue }
      const block = node && blockOf(node)
      if (!block) continue
      const mark = doc.createElement('span')
      mark.className = 'aedo-bookmark'
      mark.setAttribute('data-aedo', '')
      mark.dataset.id = m.id
      mark.setAttribute('tabindex', '-1')
      mark.setAttribute('role', 'note')
      mark.setAttribute('aria-label', 'Marcador')
      if (block.localName === 'img' || block.localName === 'hr' || block.localName === 'svg') block.before(mark)
      else block.prepend(mark)
    }
  }

  /** Go to a bookmark and move focus onto it. */
  async goTo(id: string) {
    const m = this.marks.find(x => x.id === id)
    if (!m) return
    await this.#view.goTo(m.cfi)
    const c = this.#current()
    if (!c) return
    let el = c.doc.querySelector(`.aedo-bookmark[data-id="${id}"]`)
    if (!el) { this.inject(c.doc, c.index); el = c.doc.querySelector(`.aedo-bookmark[data-id="${id}"]`) }
    if (el) this.focusElement(el)
  }
}
