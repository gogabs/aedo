// Interface sounds. Most are synthesized with Web Audio (one soft, bell-like
// timbre for all of them); page turns and chapter start/end are recorded files.

import pageUrl from './sounds/page.ogg?url'
import chapterStartUrl from './sounds/chapter-start.ogg?url'
import chapterEndUrl from './sounds/chapter-end.ogg?url'

type FileSound = 'page' | 'chapter-start' | 'chapter-end'
export type SoundName =
  | 'start' | 'pause' | 'wait' | 'end' | 'error'
  | 'bookmark-hit' | 'limit' | 'bookmark-add' | 'bookmark-remove'
  | 'engine-ready' | 'gen-done' | FileSound

export type SoundGroup = 'page' | 'chapter' | 'signal'
export const groupOf = (name: SoundName): SoundGroup =>
  name === 'page' ? 'page' : name.startsWith('chapter') ? 'chapter' : 'signal'

const FILES: Record<FileSound, string> = { page: pageUrl, 'chapter-start': chapterStartUrl, 'chapter-end': chapterEndUrl }

type Note = [freq: number, at: number, dur: number, gain?: number]

// Notes: [frequency Hz, start s, duration s, relative gain]
const PATTERNS: Record<Exclude<SoundName, FileSound>, { notes: Note[]; wave?: OscillatorType }> = {
  start: { notes: [[659, 0, .09], [988, .07, .14]] },
  pause: { notes: [[988, 0, .09], [659, .07, .14]] },
  wait: { notes: [[1320, 0, .03, .35]] },
  end: { notes: [[523, 0, .8], [659, .03, .8, .8], [784, .06, .8, .7], [1047, .09, .9, .6]] },
  error: { notes: [[196, 0, .18], [147, .12, .28]], wave: 'triangle' },
  'bookmark-hit': { notes: [[1568, 0, .16, .7]], wave: 'triangle' },
  limit: { notes: [[110, 0, .09, 1.4]], wave: 'triangle' },
  'bookmark-add': { notes: [[784, 0, .08], [1175, .06, .14]] },
  'bookmark-remove': { notes: [[1175, 0, .08], [784, .06, .14]] },
  'engine-ready': { notes: [[440, 0, .2, .7], [659, .1, .3, .7]] },
  'gen-done': { notes: [[523, 0, .12], [784, .08, .12], [1047, .16, .3]] },
}

export class Sounds {
  enabled = true
  /** Volume per group, 0–1: page turns, chapter start/end, and the synthesized signals. */
  volumes: Record<SoundGroup, number> = { page: 0.5, chapter: 0.5, signal: 0.5 }
  /** True while the voice is speaking: sounds get quieter so they never cover it. */
  speaking = false

  #ctx: AudioContext | null = null
  #buffers = new Map<FileSound, Promise<AudioBuffer>>()
  #waitTimer = 0

  #context(): AudioContext {
    if (!this.#ctx) this.#ctx = new AudioContext()
    if (this.#ctx.state === 'suspended') this.#ctx.resume()
    return this.#ctx
  }

  #level(name: SoundName) { return this.volumes[groupOf(name)] * (this.speaking ? 0.45 : 1) }

  /** Plays a sound; resolves when it has finished (immediately when sounds are off). */
  play(name: SoundName): Promise<void> {
    if (!this.enabled || this.volumes[groupOf(name)] <= 0) return Promise.resolve()
    if (name in FILES) return this.#file(name as FileSound)
    this.#synth(name as Exclude<SoundName, FileSound>)
    return Promise.resolve()
  }

  #synth(name: Exclude<SoundName, FileSound>) {
    const ctx = this.#context()
    const { notes, wave = 'sine' } = PATTERNS[name]
    const out = ctx.createGain()
    out.gain.value = 0.22 * this.#level(name)
    out.connect(ctx.destination)
    const t0 = ctx.currentTime + 0.01
    for (const [freq, at, dur, g = 1] of notes) {
      // A sine plus a quiet octave gives a soft, bell-like tone.
      for (const [mult, amp, type] of [[1, 1, wave], [2, .18, 'sine']] as [number, number, OscillatorType][]) {
        const osc = ctx.createOscillator()
        const env = ctx.createGain()
        osc.type = type
        osc.frequency.value = freq * mult
        env.gain.setValueAtTime(0, t0 + at)
        env.gain.linearRampToValueAtTime(g * amp, t0 + at + 0.006)
        env.gain.exponentialRampToValueAtTime(0.0001, t0 + at + dur)
        osc.connect(env).connect(out)
        osc.start(t0 + at)
        osc.stop(t0 + at + dur + 0.02)
      }
    }
  }

  async #file(name: FileSound): Promise<void> {
    const ctx = this.#context()
    let buf = this.#buffers.get(name)
    if (!buf) {
      buf = fetch(FILES[name]).then(r => r.arrayBuffer()).then(b => ctx.decodeAudioData(b))
      this.#buffers.set(name, buf)
    }
    const src = ctx.createBufferSource()
    src.buffer = await buf
    // A little pitch variation keeps repeated page turns from sounding mechanical.
    if (name === 'page') src.playbackRate.value = 0.96 + Math.random() * 0.08
    const g = ctx.createGain()
    g.gain.value = 0.8 * this.#level(name)
    src.connect(g).connect(ctx.destination)
    await new Promise<void>(res => { src.onended = () => res(); src.start() })
  }

  /** Soft ticking while playback waits for the engine; starts only after 1 s. */
  startWaiting() {
    this.stopWaiting()
    this.#waitTimer = window.setTimeout(() => {
      this.play('wait')
      this.#waitTimer = window.setInterval(() => this.play('wait'), 900)
    }, 1000)
  }

  stopWaiting() {
    clearTimeout(this.#waitTimer)
    clearInterval(this.#waitTimer)
    this.#waitTimer = 0
  }
}

export const sounds = new Sounds()
