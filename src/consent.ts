/**
 * Decides in code, not by the AI, whether a reply is a clear yes to placing an order.
 * Every word must be known: "yes but make it two" has unknown words, so it is not a yes.
 */
const squeeze = (s: string) => s.replace(/(.)\1+/gu, '$1') // "yesss" and "haaan" count too
const set = (s: string) => new Set(s.split(/\s+/).map(squeeze))
const YES = set('yes yeah yea yep yup ya haan han ha haa sure ok okay confirm confirmed proceed bilkul definitely absolutely हाँ हां जी बिल्कुल कन्फर्म यस ओके')
const FILLER = set('please pls plz genie the my this that it order now for me go ahead and place do kar karo kardo de dedo ji hai sahi thik theek hi thanks thank you lets just abhi bhai yaar i am want to ठीक है कर दो करो दीजिए ऑर्डर प्लीज अभी')
const PHRASE = /\b(place (it|this|that|the order|my order|order)|order (it|this|that|now|kar|karo|kardo)|go ahead|do it|(th?ik|thek) hai|kar ?do)\b|कर दो|ठीक है/u
/** "do" is also Hindi for two, so on its own it is never read as part of a yes. */
const LOOSE_DO = /(?<!\bkar |\border )\bdo\b(?! it\b)/u

export function isClearYes(text: string): boolean {
  const clean = squeeze(text.toLowerCase().normalize('NFC').replace(/['’]/g, ''))
  if (clean.includes('?')) return false
  const plain = clean.replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()
  const words = plain.split(' ')
  if (!plain || words.length > 12 || LOOSE_DO.test(plain)) return false
  return words.every(w => YES.has(w) || FILLER.has(w)) && (words.some(w => YES.has(w)) || PHRASE.test(plain))
}

export const asksToCancel = (text: string) => /cancel|radd|रद्द|कैंसल|कैंसिल/iu.test(text)
