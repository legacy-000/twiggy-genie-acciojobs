// Saves a Gemini key into .env without showing it. Run: node scripts/save-key.mjs
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const at = f => fileURLToPath(new URL(`../${f}`, import.meta.url))
const { stdin, stdout } = process
if (!stdin.isTTY) { console.log('Run this in a terminal.'); process.exit(1) }
stdout.write('\nPaste your new Gemini key here (right-click or Ctrl+V), then press Enter: ')
stdin.setRawMode(true).setEncoding('utf8').resume()
let key = ''
stdin.on('data', text => {
  for (const c of text.replace(/\x1b\[20[01]~/g, '')) {
    if (c === '\x03') { stdout.write('\nCancelled. Nothing was saved.\n'); process.exit(1) }
    if (c === '\r' || c === '\n') return void save()
    if (c === '\b' || c === '\x7f') { if (key) { key = key.slice(0, -1); stdout.write('\b \b') } } else if (c >= ' ') { key += c; stdout.write('*') }
  }
})
async function save() {
  stdin.setRawMode(false).pause()
  key = key.trim().replace(/^GEMINI_API_KEY=/, '').replace(/^["']|["']$/g, '')
  if (!/^[\w.-]{20,}$/.test(key)) { console.log('\nThat does not look like a key. Nothing was saved. Run it again.'); process.exit(1) }
  if (!existsSync(at('.env'))) copyFileSync(at('.env.example'), at('.env'))
  const env = readFileSync(at('.env'), 'utf8'), line = `GEMINI_API_KEY=${key}`
  writeFileSync(at('.env'), /^GEMINI_API_KEY=.*$/m.test(env) ? env.replace(/^GEMINI_API_KEY=.*$/m, () => line) : `${env.trimEnd()}\n${line}\n`)
  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', { headers: { 'x-goog-api-key': key } }).catch(() => null)
  console.log(res?.ok ? '\nKey saved, and Google accepts it.' : `\nKey saved, but ${res ? `Google refused it (${res.status}). Check that you copied the whole key` : 'Google could not be reached to check it'}.`)
}
