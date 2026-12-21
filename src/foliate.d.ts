// Minimal typings for the parts of foliate-js we use.
declare module '*/foliate-js/view.js' {
  export const makeBook: (file: File) => Promise<FoliateBook>
}

interface FoliateSection {
  id: string
  linear?: string
  load(): Promise<string>
  createDocument?(): Promise<Document>
  resolveHref?(href: string): string
}

interface FoliateTocItem {
  label: string
  href: string
  subitems?: FoliateTocItem[]
}

interface FoliateBook {
  metadata?: {
    title?: unknown; author?: unknown; language?: string | string[]; publisher?: unknown
    published?: string; description?: string; subject?: unknown; identifier?: string
  }
  sections: FoliateSection[]
  toc?: FoliateTocItem[]
  dir?: string
  getCover?(): Promise<Blob | null>
}

interface FoliateRenderer extends HTMLElement {
  goTo(target: { index: number; anchor?: unknown }): Promise<void>
  scrollToAnchor(anchor: Range | number, select?: boolean): Promise<void>
  getContents(): { index: number; doc: Document }[]
  setStyles(css: string | [string, string]): void
  next(): Promise<void>
  prev(): Promise<void>
  nextSection(): Promise<void>
  prevSection(): Promise<void>
}

interface FoliateLocation {
  fraction: number
  cfi: string
  range?: Range
  tocItem?: { label?: string; href?: string }
  section?: { current: number; total: number }
}

interface FoliateView extends HTMLElement {
  book: FoliateBook
  renderer: FoliateRenderer
  lastLocation: FoliateLocation | null
  open(book: File | FoliateBook): Promise<void>
  init(opts: { lastLocation?: string; showTextStart?: boolean }): Promise<void>
  goTo(target: string | number): Promise<unknown>
  getCFI(index: number, range?: Range): string
  resolveNavigation(target: string | number): { index: number; anchor?: (doc: Document) => Range | Element } | undefined
  goToFraction(f: number): Promise<void>
  goLeft(): Promise<void>
  goRight(): Promise<void>
  getSectionFractions(): number[]
  close(): void
}
