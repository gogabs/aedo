// The readable blocks of a book's chapter (paragraphs, headings, list items,
// images, separators), in reading order, for paragraph-by-paragraph navigation.

const BLOCK_SELECTOR = 'p,li,h1,h2,h3,h4,h5,h6,blockquote,dd,dt,td,th,figcaption,pre,caption,div,section,article,body'

const SKIP_SELECTOR = [
  'script', 'style', 'noscript', 'rt', 'rp', 'math', 'template',
  '[hidden]', '[aria-hidden="true"]',
  'aside[*|type~="footnote"]', 'aside[*|type~="endnote"]', 'aside[*|type~="note"]', 'aside[*|type~="rearnote"]',
  'a[*|type~="noteref"]', 'sup a[href]', 'a[href] > sup',
  '[*|type~="pagebreak"]', '[role="doc-pagebreak"]', '[role="doc-noteref"]',
  '[data-aedo]',
].join(',')

function isSkipped(el: Element | null): boolean {
  try { return !!el?.closest(SKIP_SELECTOR) } catch { return false }
}

const isImage = (el: Element) => el.localName === 'img' ||
  (el.localName === 'svg' && !!el.querySelector('image')) || el.getAttribute('role') === 'img'

/** Nearest readable block (paragraph, heading, list item, image...) containing a node. */
export function blockOf(node: Node): Element | null {
  const el = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
  if (el && (isImage(el) || el.localName === 'hr')) return el
  return el?.closest(BLOCK_SELECTOR) ?? null
}

/** Readable blocks of a document in order: blocks with letters or digits, images and separators. */
export function readableBlocks(doc: Document): Element[] {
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
  const out: Element[] = []
  const push = (el: Element | null) => { if (el && out[out.length - 1] !== el) out.push(el) }
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === Node.ELEMENT_NODE) {
      const el = n as Element
      if (isImage(el) || el.localName === 'hr') {
        push(el)
        // An svg image has no readable children.
        if (el.localName === 'svg') walker.currentNode = el.lastChild ?? el
      }
      continue
    }
    const text = (n as Text).data
    if (/[\p{L}\p{N}]/u.test(text) && !isSkipped(n.parentElement)) push(n.parentElement?.closest(BLOCK_SELECTOR) ?? null)
  }
  return out
}
