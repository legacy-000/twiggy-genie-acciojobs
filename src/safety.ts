/**
 * The one place that decides whether a dish is safe for a user.
 * Search, menus, the cart, previews and order placement all call it, so a wrong model cannot get past it.
 */
export const DIETS = ['veg', 'eggetarian', 'nonveg', 'jain'] as const
export type Diet = (typeof DIETS)[number]
export const ALLERGENS = ['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut'] as const
export type Allergen = (typeof ALLERGENS)[number]

export interface Eater { diet: Diet; allergens: Allergen[] }
export interface SafetyFacts { veg_type: 'veg' | 'egg' | 'nonveg'; jain_friendly: boolean; allergens: string[] }

/** Reasons this dish is off limits. An empty list means it is safe. */
export function problems(dish: SafetyFacts, eater: Eater): string[] {
  const why = eater.allergens.filter(a => dish.allergens.includes(a)).map(a => `contains ${label(a)}`)
  if (!fitsDiet(dish, eater.diet)) why.push(`not ${eater.diet === 'veg' ? 'vegetarian' : eater.diet}`)
  return why
}

function fitsDiet(dish: SafetyFacts, diet: Diet): boolean {
  switch (diet) {
    case 'nonveg': return true
    case 'eggetarian': return dish.veg_type === 'veg' || dish.veg_type === 'egg'
    case 'veg': return dish.veg_type === 'veg'
    case 'jain': return dish.veg_type === 'veg' && dish.jain_friendly
    default: return false // an unknown diet is never treated as "anything goes"
  }
}

export const label = (allergen: string) => allergen.replace('_', ' ')

const WORDS: Record<string, Allergen[]> = {
  dairy: ['dairy'], milk: ['dairy'], lactose: ['dairy'], paneer: ['dairy'], cheese: ['dairy'], butter: ['dairy'], ghee: ['dairy'],
  egg: ['egg'], gluten: ['gluten'], wheat: ['gluten'], maida: ['gluten'],
  peanut: ['peanut'], groundnut: ['peanut'], nut: ['peanut', 'tree_nut'],
  'tree nut': ['tree_nut'], treenut: ['tree_nut'], cashew: ['tree_nut'], almond: ['tree_nut'], pistachio: ['tree_nut'], walnut: ['tree_nut'],
  shellfish: ['shellfish'], prawn: ['shellfish'], shrimp: ['shellfish'], crab: ['shellfish'], lobster: ['shellfish'],
  soy: ['soy'], soya: ['soy'],
}

/** Turns "Peanuts" or "milk" into dataset allergens. Unknown words are returned so callers can refuse them. */
export function readAllergens(input: string[]): { allergens: Allergen[]; unknown: string[] } {
  const found = new Set<Allergen>(), unknown: string[] = []
  for (const raw of input) {
    const word = raw.trim().toLowerCase().replace(/[_\-\s]+/g, ' ')
    if (!word || word === 'none') continue
    const hit = WORDS[word] ?? WORDS[word.replace(/s$/, '')]
    if (hit) hit.forEach(a => found.add(a))
    else unknown.push(raw)
  }
  return { allergens: [...found].sort(), unknown }
}
