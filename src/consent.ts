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

/** Words that ask for food without saying which. Any other word, such as "spicy", "sweet" or "usual", is something to go on. */
const WISH = set('something anything hungry starving surprise suggest recommend food eat craving kuch bhook bhookh khana khane कुछ भूख खाना खाने')
const VAGUE = set(`a an the i im am me my some to for of want wana wanna need get give order bring have like feel feeling would love really very so just now today tonight please pls plz hi hello hey genie
  nice good great tasty yummy delicious amazing special whatever lunch dinner what should can you could us we do is it
  mujhe hume humein kya hai hain ho lagi raha rahi accha acha achha achchha achi badhiya mast bhi khilao khilado mangwao mangwa mangao chahiye do de dedo karo kar bhai yaar batao aaj abhi ka ke ki
  मुझे हमें क्या है हैं लगी रहा रही अच्छा बढ़िया भी खिलाओ मंगवाओ चाहिए दो दे कर करो आज अभी का के की`)

/** "Something nice" or "I'm hungry": nothing to search for, so Genie has to ask. An unknown word leaves it to the AI. */
export function isVague(text: string): boolean {
  const words = squeeze(text.toLowerCase().normalize('NFC').replace(/['’]/g, '')).replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim().split(' ')
  return words.length <= 12 && words.some(w => WISH.has(w)) && words.every(w => WISH.has(w) || VAGUE.has(w))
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
