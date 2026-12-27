import { plain } from './api.ts'

const PAGE = 'https://commons.wikimedia.org/wiki/File:'
interface Shot { f: string; by: string; lic: string; at?: string; z?: number; o?: string }
/** Wikimedia Commons photos, cropped and colour-adjusted. They show the kind of dish, not the restaurant's own plate. */
export const PHOTO: Record<string, Shot> = {
  hero: { f: 'Benne_dosa_served_with_chutneys_and_sambar_at_Rameshwaram_Cafe.jpg', by: 'Kavaljeet Singh', lic: 'CC BY-SA 4.0', at: '50% 45%' },
  mysore: { f: 'Dosa_with_Chutney_and_Sambhar.jpg', by: 'Pravega', lic: 'CC0', at: '50% 62%', z: 1.42, o: '46% 58%' },
  dosa: { f: 'Dosa_(163986596).jpg', by: 'Brett L.', lic: 'CC BY-SA 2.0', at: '50% 72%' },
  vada: { f: 'Aesthetic_Medu_Vadai.jpg', by: 'Thamizhpparithi Maari', lic: 'CC BY-SA 4.0', at: '42% 60%' },
  idli: { f: 'Button_idli.JPG', by: 'Randhirreddy', lic: 'CC BY-SA 3.0' },
  rice: { f: 'Picture_of_Lemon_rice_dish.JPG', by: 'Nithyasrm', lic: 'CC BY-SA 4.0', at: '40% 78%' },
  pav: { f: 'Bhaji_pav.jpg', by: 'BHAAGIi', lic: 'CC BY-SA 4.0', at: '40% 60%' },
  puri: { f: 'Crispy_Pani_Puri.jpg', by: 'Teena Sometimes', lic: 'CC BY-SA 4.0' },
  noodles: { f: 'Veghakka_noodles.jpg', by: 'Pjlakhapati', lic: 'CC BY-SA 4.0' },
  paneer: { f: 'Shahi_paneer_with_lachha_parantha.jpg', by: 'Sherlyn111', lic: 'CC BY-SA 4.0', at: '50% 25%' },
  gulab: { f: 'Bowl_of_Gulab_Jamun.JPG', by: 'Ali A. Fazal', lic: 'CC BY-SA 3.0' },
  rasmalai: { f: 'Mouthwatering_rasmalai.jpg', by: 'Priyam1307', lic: 'CC BY-SA 4.0' },
}
const KINDS: [RegExp, string][] = [
  [/mysore/i, 'mysore'], [/dosa/i, 'dosa'], [/vada$|medu vada/i, 'vada'], [/idli/i, 'idli'], [/lemon rice/i, 'rice'], [/pav bhaji/i, 'pav'],
  [/pani puri/i, 'puri'], [/veg hakka noodles/i, 'noodles'], [/paneer butter masala/i, 'paneer'], [/gulab/i, 'gulab'], [/rasmalai/i, 'rasmalai'],
]
/** The photo for a dish, or nothing: a wrong picture would be worse than none. */
export const artFor = (dish: string) => KINDS.find(([re]) => re.test(plain(dish)))?.[1]

/** Where we have no photo, a drawing of the kind of dish. Takes a dish name or a cuisine */
const DRAWINGS: [RegExp, string][] = [
  [/fish|prawn|crab|seafood/i, 'M3 12c3-4.500 9.500-5.500 14 0-4.500 5.500-11 4.500-14 0ZM17 12l4-3.500v7L17 12M7.300 11h.01M10.500 9.200c1 1.800 1 3.800 0 5.600'],
  [/biryani|rice|khichdi|upma/i, 'M4 11h16M5 11c-1.500 6 1.500 9 7 9s8.500-3 7-9M7 11c.5-3 2.300-4 5-4s4.500 1 5 4M12 7V5M2.500 13.500h2M19.500 13.500h2'],
  [/healthy|salad|sprouts|bowl|bhel|chaat/i, 'M3 12h18c0 4.500-3.500 8-9 8s-9-3.500-9-8ZM8 12c-2-3-.5-6 3-7 1 3 0 5.500-3 7ZM12.500 12c.2-3 2.500-5 6-4.500-.3 2.700-2 4.300-4.500 4.500'],
  [/dessert|custard|brownie|chikki/i, 'M5 11h14l-2 5c-.8 2-2.500 3-5 3s-4.200-1-5-3l-2-5ZM6.500 11C6 7.500 8.500 5.500 12 5.500s6 2 5.500 5.500M12 5.500V4M9 21h6'],
  [/pav|dabeli|roll|paratha|bhature/i, 'M4 11c0-3.500 3.500-5.500 8-5.500s8 2 8 5.500H4ZM4 14.500c1.500-1.300 2.700 1.300 4 0s2.700 1.300 4 0 2.700 1.300 4 0 2.500 1.300 4 0M5 17.500c0 1 .8 1.500 2 1.500h10c1.200 0 2-.5 2-1.500M9 8.500h.01M13 7.800h.01'],
]
const CURRY = 'M3 12h18c0 4.500-3.500 8-9 8s-9-3.500-9-8ZM8.500 9c-1.200-1.500 1.200-2.500 0-4M12 9c-1.200-1.500 1.200-2.500 0-4M15.500 9c-1.200-1.500 1.200-2.500 0-4'

export function Photo({ art, name = '' }: { art?: string; name?: string }) {
  const p = art && PHOTO[art]
  if (!p) return <i className="none" aria-hidden="true"><svg viewBox="0 0 24 24"><path d={DRAWINGS.find(([re]) => re.test(name))?.[1] ?? CURRY} /></svg></i>
  return <img className={`ph ph-${art}`} src={`/photos/${art}.jpg`} alt="" style={{ objectPosition: p.at, transformOrigin: p.o, ['--z' as any]: p.z ?? 1 }} />
}
export const Credits = () => <ul>{Object.values(PHOTO).map(p => <li key={p.f}>
  <a href={PAGE + encodeURIComponent(p.f)} target="_blank" rel="noreferrer">{p.f.replace(/_/g, ' ').replace(/\.jpe?g$/i, '')}</a><br />{p.by}, {p.lic}</li>)}</ul>

export interface Theme { ground: string; accent: string; shot?: string; head: string; line: string }
export const THEME: Record<string, Theme> = {
  'South Indian': { ground: '#030d06', accent: '#f2b83c', shot: 'hero', head: 'Crisp dosa, hot sambar', line: 'Straight off the tawa' },
  'North Indian': { ground: '#0a1005', accent: '#f3a648', shot: 'paneer', head: 'Rich, buttery, worth sharing', line: 'Curries made for tearing naan into' },
  Chinese: { ground: '#0f1106', accent: '#f39a55', shot: 'noodles', head: 'Hot off the wok', line: 'Smoky noodles, tossed over a high flame' },
  'Street Food': { ground: '#071006', accent: '#e6cf48', shot: 'pav', head: 'Chaat-stall favourites', line: 'Buttery, crisp and plenty of tang' },
  Desserts: { ground: '#150c07', accent: '#f2ab8e', shot: 'gulab', head: 'Always room for sweet', line: 'Something warm, or something cool' },
  Biryani: { ground: '#120e05', accent: '#f0b04a', head: 'Lift the lid', line: 'Long-grain rice, slow-cooked with spice' },
  Healthy: { ground: '#041008', accent: '#b9d65c', head: 'Fresh and light', line: 'Salads, bowls and sprouts' },
  Seafood: { ground: '#04100d', accent: '#f0a878', head: 'From the coast', line: 'Curries and fries, cooked to order' },
}
const TIMES: [number, string, string][] = [[5, 'Good morning. Dosa time.', 'South Indian'], [11, 'Good afternoon. Lunch?', 'North Indian'], [16, 'Good evening. Snack time.', 'Street Food'], [19, 'Good evening. Noodle night.', 'Chinese'], [23, 'Still up? Go on, dessert.', 'Desserts']]
export function timeOfDay(hour = new Date().getHours()) {
  const t = TIMES.findLast(x => hour >= x[0]) ?? TIMES[4]!
  return { greeting: t[1], cuisine: t[2] }
}

export const Mark = ({ kind }: { kind: string }) => {
  const c = kind === 'veg' ? '#0a7a35' : kind === 'egg' ? '#c98a00' : '#b3261e'
  return <svg className="mark" viewBox="0 0 17 17" role="img" aria-label={{ veg: 'Vegetarian', egg: 'Contains egg' }[kind] ?? 'Non-vegetarian'}>
    <rect x="1" y="1" width="15" height="15" fill="#fff" stroke={c} strokeWidth="2" /><circle cx="8.5" cy="8.5" r="4" fill={c} /></svg>
}
export const Heat = ({ n }: { n: number }) => <span className="heat" role="img" aria-label={`Spice ${n} of 5`}>{[1, 2, 3, 4, 5].map(i =>
  <svg key={i} className={i <= n ? 'on' : ''} viewBox="0 0 8 14" aria-hidden="true"><path d="M4 0h1.4v2.2C7.6 3 8 5 7.4 7.4 6.6 10.6 4 13 .8 14 2.6 11.5 1.6 9 1.2 6.6.9 4.200 2 2.500 4 2.200z" /></svg>)}</span>
export const GenieMark = () => <svg viewBox="0 0 32 32" aria-hidden="true"><path d="M16 3.500C8.500 3.500 3 8.300 3 14.500c0 3.700 2 6.900 5 8.900l-.9 5.100 5.500-3.300c1.100.2 2.200.3 3.400.3 7.500 0 13-4.800 13-11S23.500 3.500 16 3.500Z" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" /><path d="M16 8.300c.7 4 2.200 5.500 6.200 6.200-4 .7-5.500 2.200-6.200 6.200-.7-4-2.200-5.500-6.200-6.200 4-.7 5.500-2.200 6.200-6.200Z" fill="currentColor" /></svg>
