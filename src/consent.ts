/**
 * Decides in code, not by the AI, whether a reply is a clear yes to placing an order.
 * Every word must be known: "yes but make it two" has unknown words, so it is not a yes.
 */
const squeeze = (s: string) => s.replace(/(.)\1+/gu, '$1') // "yesss" and "haaan" count too
const set = (s: string) => new Set(s.split(/\s+/).map(squeeze))
const YES = set('yes yeah yea yep yup ya haan han ha haa sure ok okay confirm confirmed proceed bilkul definitely absolutely हाँ हां जी बिल्कुल बिलकुल कन्फर्म कंफर्म यस येस ओके')
const FILLER = set('please pls plz genie the my this that it order now for me go ahead and place do kar karo kardo de dedo ji hai sahi thik theek hi thanks thank you lets just abhi bhai yaar i am want to ठीक है कर दो करो दीजिए दे दीजिये करें प्लेस यह ये सही ऑर्डर प्लीज प्लीज़ अभी')
const PHRASE = /\b(place (it|this|that|the order|my order|order)|order (it|this|that|now|kar|karo|kardo)|go ahead|do it|(th?ik|thek) hai|kar ?do)\b|(कर|दे) (दो|दीजिए|दीजिये)|ठीक है/u
/** "do" is also Hindi for two, so on its own it is never read as part of a yes. */
const LOOSE_DO = /(?<!\bkar |\border )\bdo\b(?! it\b)|(?<!(?:^| )(?:कर|दे) )(?<![\p{L}\p{M}])दो(?![\p{L}\p{M}])/u

export function isClearYes(text: string): boolean {
  const clean = squeeze(text.toLowerCase().normalize('NFC').replace(/['’]/g, ''))
  if (clean.includes('?')) return false
  const plain = clean.replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()
  const words = plain.split(' ')
  if (!plain || words.length > 12 || LOOSE_DO.test(plain)) return false
  return words.every(w => YES.has(w) || FILLER.has(w)) && (words.some(w => YES.has(w)) || PHRASE.test(plain))
}

/** Everyday Hindi words that are not also English ones. */
const HINDI = /[\u0900-\u097F]|\b(hai|hain|kar|karo|kardo|chahiye|chaahiye|mujhe|mera|meri|mere|kya|kahan|kaha|kitna|kitne|kitni|nahi|nahin|haan|aur|ek|teen|chaar|paanch|wala|wali|teekha|theek|thik|bas|bhai|yaar|batao|dikhao|hatao|kuch|khana|meetha|bhi|lekin|abhi|jaldi|sasta|mangwa|mangao|mein|bhej|bhejo|bhejna|bhejiye|yahan|gaya|gayi|jayega|jayenge|hoga|karna|kiya)\b/iu
/** Follows the latest message that is long enough to tell; "yes" or "ok" keeps the language already in use. */
export function replyLanguage(messages: string[]): 'English' | 'Hinglish' {
  const last = messages.findLast(m => HINDI.test(m) || m.trim().split(/\s+/).length > 2)
  return last && HINDI.test(last) ? 'Hinglish' : 'English'
}
export const hasHindi = (text: string) => HINDI.test(text)

export const asksToCancel = (text: string) => /cancel|radd|रद्द|कैंसल|कैंसिल/iu.test(text)
