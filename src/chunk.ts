// Groups consecutive sentences into chunks for synthesis. Short sentences read
// one by one sound choppy (each request gets its own intonation contour and
// edges), so they are merged until the chunk reaches a comfortable length.

export interface ChunkInput {
  text: string        // normalized text, as sent to the model
  para: number        // paragraph index
  standalone: boolean // headings and title-like lines stay alone
}

export interface Chunk {
  first: number       // index of the first sentence
  last: number        // index of the last sentence (inclusive)
  text: string
  /** Relative duration estimate of each sentence, for in-chunk highlighting and seeking. */
  weights: number[]
}

export function makeChunks(items: ChunkInput[], min = 140, max = 320): Chunk[] {
  const chunks: Chunk[] = []
  let cur: Chunk | null = null
  const flush = () => { if (cur) chunks.push(cur); cur = null }
  const weight = (t: string) => t.length + 8 // + a little for the pause after each sentence

  items.forEach((it, i) => {
    if (it.standalone) {
      flush()
      chunks.push({ first: i, last: i, text: it.text, weights: [weight(it.text)] })
      return
    }
    if (cur) {
      const len = cur.text.length
      const newPara = items[cur.last].para !== it.para
      const fits = len + 1 + it.text.length <= max
      // A very short sentence still joins a full chunk of its own paragraph rather than being read alone.
      const tinyTail = it.text.length < 40 && !newPara && fits
      if (!fits || (len >= min && !tinyTail) || (newPara && len >= min * 0.6)) flush()
    }
    if (!cur) cur = { first: i, last: i, text: it.text, weights: [weight(it.text)] }
    else {
      cur.last = i
      cur.text += ' ' + it.text
      cur.weights.push(weight(it.text))
    }
  })
  flush()
  return chunks
}

/** Fraction (0–1) of the chunk's audio at which sentence `index` starts. */
export function sentenceStart(chunk: Chunk, index: number): number {
  const total = chunk.weights.reduce((a, b) => a + b, 0)
  let acc = 0
  for (let i = chunk.first; i < index; i++) acc += chunk.weights[i - chunk.first]
  return total ? acc / total : 0
}

/** Sentence index being spoken at a fraction (0–1) of the chunk's audio. */
export function sentenceAt(chunk: Chunk, fraction: number): number {
  const total = chunk.weights.reduce((a, b) => a + b, 0)
  let acc = 0
  for (let i = 0; i < chunk.weights.length; i++) {
    acc += chunk.weights[i]
    if (fraction * total < acc) return chunk.first + i
  }
  return chunk.last
}
