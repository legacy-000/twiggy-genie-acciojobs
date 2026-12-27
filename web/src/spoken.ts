import { hasHindi } from '../../src/consent.ts'

/** What is read aloud. The screen always shows the original. No browser code here, so it can be tested on its own. */
export function speakable(text: string, hindi = hasHindi(text)): string {
  const there = hindi ? 'screen par' : 'on your screen'
  return text
    .replace(/\s*\((?:order )?(?:id|number)?:?\s*#?TG[A-Z0-9]{8}\)/gi, '')
    .replace(/#?\bTG[A-Z0-9]{8}\b/g, there) // nobody wants ten letters spelled out
    .replace(/\bTC(\d{6})\b/g, (_, n: string) => [...n].join(' ')) // a complaint number is read digit by digit
    .replace(/₹\s?([\d,]+)/g, (_, n: string) => `${n.replaceAll(',', '')} rupees`)
    .replace(/[*_`#]/g, '').replace(/\s+/g, ' ').trim()
}

/** Takes whole sentences off the front of a reply that is still arriving. */
export function sentences(buffer: string): { ready: string[]; rest: string } {
  const ready: string[] = []
  let rest = buffer
  for (let m; (m = /^[\s\S]*?[.!?।]+["')]*\s+/.exec(rest)); rest = rest.slice(m[0].length)) ready.push(m[0].trim())
  return { ready, rest }
}

/**
 * Facts a listener needs before saying yes, taken from the preview and profile, not from the AI:
 * the allergies that were checked, and the total and address if Genie left them out.
 */
export function beforeYes(reply: string, total: number, allergies: string[], hindi: boolean, address = ''): string {
  const said = reply.replaceAll(',', ''), out: string[] = []
  if (!new RegExp(`(?<!\\d)${total}(?!\\d)`).test(said)) out.push(hindi ? `Total ₹${total} hai.` : `The total is ₹${total}.`)
  if (address && !reply.toLowerCase().includes(address.split(',')[0]!.trim().toLowerCase())) out.push(hindi ? `Delivery ${address} par hogi.` : `It goes to ${address}.`)
  if (allergies.length) out.push(hindi ? `${allergies.join(' aur ')} ki allergy check kar li hai.` : `I checked it for your ${allergies.join(' and ')} allergy.`)
  return out.join(' ')
}

/** Puts facts in front of the closing question, so the question is the last thing heard. */
export function withFacts(reply: string, facts: string): string {
  if (!facts) return reply
  const { ready, rest } = sentences(reply)
  return (rest.trim().endsWith('?') ? [...ready, facts, rest] : [reply, facts]).map(s => s.trim()).filter(Boolean).join(' ')
}
