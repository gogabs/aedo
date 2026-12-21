import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeChunks, sentenceAt, sentenceStart } from '../src/chunk.ts'

const s = (text: string, para: number, standalone = false) => ({ text, para, standalone })

test('short dialogue lines are merged, headings stay alone', () => {
  const items = [
    s('Capítulo dois', 0, true),
    s('Bom dia!', 1), s('disse ele.', 1),
    s('Olá.', 2),
    s('Tudo bem?', 3),
    s('Sim, tudo.', 4),
  ]
  const chunks = makeChunks(items)
  assert.equal(chunks.length, 2)
  assert.deepEqual([chunks[0].first, chunks[0].last], [0, 0])
  assert.deepEqual([chunks[1].first, chunks[1].last], [1, 5])
  assert.equal(chunks[1].text, 'Bom dia! disse ele. Olá. Tudo bem? Sim, tudo.')
})

test('long sentences are not merged past the max', () => {
  const long = 'a'.repeat(200)
  const chunks = makeChunks([s(long, 0), s(long, 0), s('curta.', 0)])
  assert.deepEqual(chunks.map(c => [c.first, c.last]), [[0, 0], [1, 2]])
})

test('every sentence belongs to exactly one chunk, in order', () => {
  const items = Array.from({ length: 50 }, (_, i) => s('x'.repeat(10 + (i * 37) % 120), Math.floor(i / 3), i % 17 === 0))
  const chunks = makeChunks(items)
  let next = 0
  for (const c of chunks) { assert.equal(c.first, next); next = c.last + 1 }
  assert.equal(next, items.length)
})

test('in-chunk positions', () => {
  const [c] = makeChunks([s('aaaa.', 0), s('bbbb.', 0), s('cccc.', 0)])
  assert.equal(sentenceStart(c, 0), 0)
  assert.ok(Math.abs(sentenceStart(c, 1) - 1 / 3) < 1e-9)
  assert.equal(sentenceAt(c, 0.1), 0)
  assert.equal(sentenceAt(c, 0.5), 1)
  assert.equal(sentenceAt(c, 0.99), 2)
})
