import { useEffect, useRef, useState } from 'react'
import type { Preview } from './api.ts'
import { hear, Speaker, voiceSettings, voicesFor, type Tongue } from './speech.ts'
import { beforeYes, withFacts } from './spoken.ts'

export interface Said { text: string; failed: boolean; placed: boolean; preview?: Preview }
export type Talk = (message: string, onText?: (delta: string) => void) => Promise<Said | undefined>
type Stage = 'listening' | 'thinking' | 'speaking' | 'idle'
const LABEL: Record<Stage, string> = { listening: 'Listening', thinking: 'Thinking', speaking: 'Genie is speaking', idle: 'Your turn' }
const BARS = [.25, .5, .35, .8, .55, 1, .7, .9, .45, .75, .3, .6, .4, .85, .5, .25]
/** Below this the browser is mostly guessing. A guess is never sent, least of all as a yes. */
const UNSURE = .5

const remembered = (): Tongue => { try { return localStorage.getItem('voice') === 'hi-IN' ? 'hi-IN' : 'en-IN' } catch { return 'en-IN' } }

/** A conversation by voice: listen, ask Genie, read the answer aloud, listen again. It goes through the same chat, so the same rules apply. */
export function Voice({ talk, waiting, allergies, close }: { talk: Talk; waiting: boolean; allergies: string[]; close: () => void }) {
  const [stage, setStage] = useState<Stage>('listening'), [caption, setCaption] = useState(''), [tongue, setTongue] = useState(remembered)
  const latest = useRef(talk), turn = useRef(0), ear = useRef<ReturnType<typeof hear>>(undefined), mouth = useRef<Speaker>(undefined), leave = useRef<HTMLButtonElement>(null)
  latest.current = talk // the conversation outlives a single render

  const quiet = () => { turn.current++; ear.current?.abort(); mouth.current?.stop() }

  const converse = async (lang: Tongue) => {
    quiet()
    const mine = turn.current, over = () => mine !== turn.current
    for (;;) {
      setStage('listening'); setCaption('')
      ear.current = hear(lang, t => { if (!over()) setCaption(t) })
      const heard = await ear.current.heard
      if (over()) return
      if ('problem' in heard) { setCaption(heard.problem); return setStage('idle') }
      const mouthNow = mouth.current = new Speaker(lang, () => { if (!over()) setStage('speaking') })
      if (heard.confidence > 0 && heard.confidence < UNSURE) {
        const again = lang === 'hi-IN' ? 'Theek se sunai nahi diya. Ek baar phir boliye?' : 'I didn’t catch that clearly. Could you say it again?'
        setCaption(again)
        await mouthNow.end(again)
        if (over()) return
        continue
      }
      setStage('thinking'); setCaption(heard.text)
      let reply = ''
      const silence = setTimeout(() => { if (!over()) mouthNow.fill(lang === 'hi-IN' ? 'Ek minute.' : 'One moment.') }, 2000)
      const said = await latest.current(heard.text, delta => { clearTimeout(silence); if (over()) return; reply += delta; setCaption(reply); mouthNow.feed(delta) })
      clearTimeout(silence)
      if (over()) return
      if (!said) { setCaption('Genie is still busy with your last request. Try again in a moment.'); return setStage('idle') }
      const facts = said.preview && !said.failed ? beforeYes(said.text, said.preview.total, allergies, lang === 'hi-IN', said.preview.delivery_address) : ''
      setCaption(withFacts(said.text, facts))
      await mouthNow.end(facts)
      if (over()) return
      if (said.failed || said.placed) return setStage('idle') // finished, or needs a look: do not keep the microphone open
    }
  }
  useEffect(() => { leave.current?.focus(); void converse(tongue); return quiet }, []) // eslint-disable-line

  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    addEventListener('keydown', esc)
    return () => removeEventListener('keydown', esc)
  })

  const choose = (t: Tongue) => { try { localStorage.setItem('voice', t) } catch { /* only a preference */ } setTongue(t); void converse(t) }
  const hint = tongue === 'hi-IN' ? (waiting ? 'Order karne ke liye “haan” boliye, ya kuch badliye' : 'Kya khaana hai?') : waiting ? 'Say yes to order, or tell me what to change' : 'What would you like to eat?'
  return <section className="voice" data-s={stage} aria-label="Voice ordering">
    <div className="vtop"><p className="state" role="status">{LABEL[stage]}</p>
      <div className="tongue" role="group" aria-label="Language you speak">{([['en-IN', 'English'], ['hi-IN', 'हिन्दी']] as const).map(([t, name]) => <button key={t} lang={t} aria-pressed={tongue === t} disabled={stage === 'thinking'} onClick={() => choose(t)}>{name}</button>)}</div></div>
    <p className={`cap${caption ? '' : ' hintcap'}`}>{caption || hint}</p>
    <div className="orb" aria-hidden="true">{BARS.map((h, i) => <i key={i} style={{ ['--h' as any]: h, animationDelay: `${i * -.13}s` }} />)}</div>
    <div className="acts">
      {stage === 'listening' && <button className="btn main" onClick={() => ear.current?.stop()}>Done</button>}
      {stage === 'speaking' && <button className="btn main" onClick={() => void converse(tongue)}>Speak now</button>}
      {stage === 'idle' && <button className="btn main" onClick={() => void converse(tongue)}>Speak again</button>}
      <button className="btn" ref={leave} onClick={close}>Use keyboard</button></div>
    <Sound key={tongue} hindi={tongue === 'hi-IN'} test={() => { quiet(); setStage('idle'); mouth.current = new Speaker(tongue, () => {}); void mouth.current.end(tongue === 'hi-IN' ? 'Namaste, main Genie hoon.' : 'Hi, I’m Genie. What would you like to eat?') }} pause={() => { quiet(); setStage('idle') }} busy={stage === 'thinking'} />
    <p className="fine">Your browser turns speech into text and may send the sound to its maker to do so.</p>
  </section>
}

/** Speed and voice. Opening it stops the microphone, so the settings are not taken for an order. */
function Sound({ hindi, test, pause, busy }: { hindi: boolean; test: () => void; pause: () => void; busy: boolean }) {
  const [now, setNow] = useState(voiceSettings.read), [voices, setVoices] = useState(() => voicesFor(hindi)), key = hindi ? 'hi' : 'en'
  useEffect(() => {
    const load = () => setVoices(voicesFor(hindi))
    window.speechSynthesis?.addEventListener?.('voiceschanged', load) // some browsers list their voices only later
    return () => window.speechSynthesis?.removeEventListener?.('voiceschanged', load)
  }, [hindi])
  const change = (c: object) => { voiceSettings.save(c); setNow(voiceSettings.read()) }
  if (busy) return null
  return <details className="sound" onToggle={e => { if (e.currentTarget.open) pause() }}><summary>Voice settings</summary>
    <label className="field">Speed<select value={now.rate} onChange={e => change({ rate: Number(e.target.value) })}><option value={.85}>Slow</option><option value={1.05}>Normal</option><option value={1.3}>Fast</option></select></label>
    <label className="field">Voice<select value={now[key]} onChange={e => change({ [key]: e.target.value })}><option value="">Automatic</option>{voices.map(v => <option key={v.voiceURI} value={v.name}>{v.name}</option>)}</select></label>
    <button className="btn" onClick={test}>Try it</button></details>
}
