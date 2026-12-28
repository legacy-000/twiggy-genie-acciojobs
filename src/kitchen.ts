import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { Dish, Offer } from './catalog.ts'
import type { Commerce } from './commerce.ts'
import type { Db, Sql } from './db.ts'
import { AppError } from './errors.ts'
import type { Member } from './partners.ts'
import { ALLERGENS, label, readAllergens } from './safety.ts'

const MAX_ADDED = 30
export const NewDish = z.object({
  // Genie reads dish names, so nothing that could pass for an instruction: short, and only plain characters
  name: z.string().trim().min(3).max(40).regex(/^[A-Za-z][A-Za-z '&()-]*$/, 'Use letters only.'),
  price: z.number().int().min(10).max(5000), prep_minutes: z.number().int().min(1).max(120), spice_level: z.number().int().min(0).max(5),
  veg_type: z.enum(['veg', 'egg', 'nonveg']), jain_friendly: z.boolean().default(false), allergens: z.array(z.enum(ALLERGENS)).max(7),
  /** The form asks this separately, so an empty allergen list is an answer and not something forgotten. */
  allergens_checked: z.literal(true, 'Confirm that you checked the allergens.'),
})
export const NewOffer = z.object({ percent: z.number().int().min(5).max(60), min_subtotal: z.number().int().min(0).max(5000), max_discount: z.number().int().min(10).max(1000), dish_ids: z.array(z.string().max(20)).min(1).max(200).nullable() })

/**
 * A manager's own dishes and offer. Dishes from the dataset cannot be changed, and automated test accounts see neither
 * the added dishes nor any offer, so what a restaurant does here cannot change a graded answer.
 */
export class Kitchen {
  constructor(private readonly db: Db, private readonly commerce: Commerce) {}

  menu(me: Member) {
    this.managerOnly(me)
    const { menus, offers } = this.commerce.catalog
    return {
      dishes: menus.get(me.restaurant_id)!.filter(d => !d.removed).map(d => ({ dish_id: d.id, name: d.name, price: d.price, veg_type: d.veg_type, spice_level: d.spice_level, allergens: d.allergens, added: !!d.added })),
      offer: offers.get(me.restaurant_id) ?? null,
    }
  }

  async addDish(me: Member, d: z.output<typeof NewDish>) {
    this.managerOnly(me)
    contradiction(d)
    const id = `X${randomBytes(4).toString('hex').toUpperCase()}`
    const dish = await this.db.tx(async sql => {
      await sql.query('SELECT 1 FROM restaurants WHERE id=$1 FOR UPDATE', [me.restaurant_id])
      const { rows } = await sql.query<{ name: string; added: boolean }>('SELECT name,added FROM dishes WHERE restaurant_id=$1 AND removed_at IS NULL', [me.restaurant_id])
      if (rows.some(r => r.name.toLowerCase() === d.name.toLowerCase())) throw new AppError('dish_exists', 'Your menu already has a dish with this name.', 409)
      if (rows.filter(r => r.added).length >= MAX_ADDED) throw new AppError('menu_full', `You can add up to ${MAX_ADDED} dishes.`, 409)
      // Its rating starts at the restaurant's own, because nobody has rated the dish yet
      const { rows: [made] } = await sql.query<Dish>(`INSERT INTO dishes (id,restaurant_id,name,veg_type,jain_friendly,spice_level,allergens,price,prep_minutes,rating,added)
        SELECT $1,id,$3,$4,$5,$6,$7,$8,$9,rating,true FROM restaurants WHERE id=$2 RETURNING id,restaurant_id,name,veg_type,jain_friendly,spice_level,allergens,price,prep_minutes,rating,added`,
        [id, me.restaurant_id, d.name, d.veg_type, d.jain_friendly, d.spice_level, d.allergens, d.price, d.prep_minutes])
      await this.log(sql, me, 'dish_added', `${d.name}, ₹${d.price}`)
      return made!
    })
    this.commerce.catalog.add(dish)
    return this.menu(me)
  }

  async removeDish(me: Member, dishId: string) {
    this.managerOnly(me)
    await this.db.tx(async sql => {
      const { rows: [d] } = await sql.query<{ name: string }>('UPDATE dishes SET removed_at=now() WHERE id=$1 AND restaurant_id=$2 AND added AND removed_at IS NULL RETURNING name', [dishId, me.restaurant_id])
      if (!d) throw new AppError('dish_not_found', 'You can only remove dishes that you added.', 404)
      await this.log(sql, me, 'dish_removed', d.name)
    })
    this.commerce.catalog.dishes.get(dishId)!.removed = true
    return this.menu(me)
  }

  /** dish_ids null covers the whole menu. A preview that showed the old offer stops being valid by itself. */
  async setOffer(me: Member, o: z.output<typeof NewOffer>) {
    this.managerOnly(me)
    const mine = new Set(this.commerce.catalog.menus.get(me.restaurant_id)!.filter(d => !d.removed).map(d => d.id))
    if (o.dish_ids?.some(id => !mine.has(id))) throw new AppError('dish_not_found', 'The offer includes a dish that is not on your menu.', 404)
    const offer: Offer = { restaurant_id: me.restaurant_id, ...o }
    await this.db.tx(async sql => {
      await sql.query(`INSERT INTO offers (restaurant_id,percent,min_subtotal,max_discount,dish_ids) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (restaurant_id) DO UPDATE SET percent=EXCLUDED.percent,min_subtotal=EXCLUDED.min_subtotal,max_discount=EXCLUDED.max_discount,dish_ids=EXCLUDED.dish_ids`, [me.restaurant_id, o.percent, o.min_subtotal, o.max_discount, o.dish_ids])
      await this.log(sql, me, 'offer_set', `${o.percent}% from ₹${o.min_subtotal}, up to ₹${o.max_discount}, ${o.dish_ids ? `${o.dish_ids.length} dishes` : 'whole menu'}`)
    })
    this.commerce.catalog.offers.set(me.restaurant_id, offer)
    return this.menu(me)
  }

  async clearOffer(me: Member) {
    this.managerOnly(me)
    await this.db.tx(async sql => { await sql.query('DELETE FROM offers WHERE restaurant_id=$1', [me.restaurant_id]); await this.log(sql, me, 'offer_ended', '') })
    this.commerce.catalog.offers.delete(me.restaurant_id)
    return this.menu(me)
  }

  private managerOnly(me: Member) { if (me.role !== 'manager') throw new AppError('managers_only', 'Only the manager can change the menu.', 403) }
  private log(sql: Sql, me: Member, event: string, detail: string) {
    return sql.query('INSERT INTO audit_log (at,event,role,staff_id,detail) VALUES ($1,$2,$3,$4,$5)', [this.commerce.now(), event, me.role, me.id, detail])
  }
}

/** Catches the obvious slips. A name says little, so this is a safety net and not proof that the answers are right. */
function contradiction(d: z.output<typeof NewDish>) {
  const words = d.name.toLowerCase().match(/[a-z]+/g) ?? [], has = (list: string) => words.some(w => list.split(' ').includes(w.replace(/s$/, '')))
  const missing = words.flatMap(w => readAllergens([w]).allergens).filter(a => !d.allergens.includes(a))
  if (missing.length) throw new AppError('allergen_missing', `${d.name} sounds like it contains ${[...new Set(missing)].map(label).join(' or ')}. Tick it, or change the name.`)
  if (d.veg_type !== 'nonveg' && has('chicken mutton lamb beef pork fish prawn shrimp crab lobster meat keema bacon ham')) throw new AppError('not_vegetarian', `${d.name} does not sound vegetarian. Choose Non-vegetarian.`)
  if (d.veg_type === 'veg' && has('egg anda omelette')) throw new AppError('not_vegetarian', `${d.name} sounds like it contains egg.`)
  if (d.jain_friendly && (d.veg_type !== 'veg' || has('onion garlic potato aloo carrot radish beetroot'))) throw new AppError('not_jain', `${d.name} does not sound suitable for a Jain diet.`)
}
