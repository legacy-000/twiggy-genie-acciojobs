import { hasHindi } from '../../src/consent.ts'
import { sentences, speakable } from './spoken.ts'

export type Tongue = 'en-IN' | 'hi-IN'
export type Heard = { text: string; confidence: number } | { problem: string }

const Recognition = () => (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition
/** Chrome, Edge and Safari can listen. Elsewhere the microphone button is not shown and typing works as always. */
export const canListen = () => !!Recognition()

const PROBLEM: Record<string, string> = {
  'not-allowed': 'The microphone is blocked. Allow it from the address bar, or use the keyboard.',
  'service-not-allowed': 'This browser does not allow speech here. Use the keyboard instead.',
  'audio-capture': 'No microphone was found. Plug one in, or use the keyboard.',
  network: 'The browser’s speech service can’t be reached. Try again, or use the keyboard.',
  'language-not-supported': 'This browser can’t listen in that language. Try the other one.',
}
const SILENCE = 'I didn’t hear anything. Tap Speak again when you’re ready.'

/** Listens for one thing the user says. */
export function hear(lang: Tongue, onWords: (text: string) => void) {
  const r = new (Recognition())()
  Object.assign(r, { lang, interimResults: true, continuous: false, maxAlternatives: 1 })
  let text = '', confidence = 0, problem = '', settle: (h: Heard) => void
  const heard = new Promise<Heard>(ok => { settle = ok })
  const finish = () => { clearTimeout(quiet); settle(text ? { text, confidence } : { problem: problem || SILENCE }) }
  const quiet = setTimeout(() => { r.abort(); finish() }, 15_000) // some browsers never report silence
  r.onresult = (e: any) => {
    const parts = [...e.results] as any[]
    text = parts.map(p => p[0].transcript).join(' ').replace(/\s+/g, ' ').trim()
    const known = parts.map(p => p[0].confidence).filter(c => c > 0)
    confidence = known.length && parts.every(p => p.isFinal) ? Math.min(...known) : 0
    clearTimeout(quiet)
    onWords(text)
  }
  r.onerror = (e: any) => { problem = PROBLEM[e.error] ?? '' }
  r.onend = finish
  try { r.start() } catch { problem = 'Listening could not start. Try again, or use the keyboard.'; finish() }
  return { heard, stop: () => r.stop(), abort: () => { text = ''; r.abort(); finish() } }
}

/** How Genie sounds, remembered in this browser. An empty name leaves the choice to us. */
export const voiceSettings = {
  read(): { rate: number; en: string; hi: string } { try { return { rate: 1.05, en: '', hi: '', ...JSON.parse(localStorage.getItem('voice-settings') ?? '{}') } } catch { return { rate: 1.05, en: '', hi: '' } } },
  save(change: object) { try { localStorage.setItem('voice-settings', JSON.stringify({ ...this.read(), ...change })) } catch { /* only a preference */ } },
}
/** Voices on this device that can read this language. */
export const voicesFor = (hindi: boolean) => (window.speechSynthesis?.getVoices() ?? []).filter(v => v.lang.toLowerCase().startsWith(hindi ? 'hi' : 'en'))

function voiceFor(hindi: boolean) {
  const all = speechSynthesis.getVoices(), chosen = voiceSettings.read()[hindi ? 'hi' : 'en'], mine = chosen && all.find(v => v.name === chosen)
  if (mine) return mine
  const want = hindi ? ['hi-IN', 'en-IN', 'en'] : ['en-IN', 'en-GB', 'en']
  for (const w of want) { const v = all.find(x => x.lang.replace('_', '-').startsWith(w)); if (v) return v }
}

/** Reads a reply aloud sentence by sentence while it is still arriving, so the user is not left waiting for the end. */
export class Speaker {
  private buffer = ''
  private queue = Promise.resolve()
  private stopped = false
  private halt = () => {}
  constructor(private readonly tongue: Tongue, private readonly onStart: () => void) {}

  feed(delta: string) {
    const { ready, rest } = sentences(this.buffer + delta)
    this.buffer = rest
    for (const s of ready) this.say(s)
  }
  /** Says what is left, and resolves when everything has been said. */
  async end(extra = '') {
    const last = this.buffer.trim(), all = last.endsWith('?') ? [extra, last] : [last, extra] // the question comes last
    this.buffer = ''
    for (const s of all) if (s) this.say(s)
    await this.queue
  }
  /** A word or two while Genie is still working. */
  fill(text: string) { this.say(text, false) }
  stop() { this.stopped = true; this.halt(); window.speechSynthesis?.cancel() }

  private say(sentence: string, answer = true) { this.queue = this.queue.then(() => this.utter(sentence, answer)) }
  private utter(sentence: string, answer: boolean) {
    return new Promise<void>(done => {
      const hindi = this.tongue === 'hi-IN' || hasHindi(sentence), text = speakable(sentence, hindi)
      if (this.stopped || !text) return done()
      if (answer) this.onStart()
      const finish = () => { clearTimeout(late); this.halt = () => {}; done() }
      // Without a voice, or if the browser forgets to say it has finished, leave time to read the caption
      const voice = window.speechSynthesis && voiceFor(hindi), late = setTimeout(finish, voice ? 4000 + (text.length * 115) / voiceSettings.read().rate : 600 + text.length * 45)
      this.halt = finish
      if (!voice) return
      const u = new SpeechSynthesisUtterance(text)
      Object.assign(u, { voice, lang: voice.lang, rate: voiceSettings.read().rate, onend: finish, onerror: finish })
      speechSynthesis.speak(u)
    })
  }
}
