import { createHash, randomBytes } from 'node:crypto'
import type { Commerce, User } from './commerce.ts'
import type { Db, Sql } from './db.ts'
import { AppError } from './errors.ts'
import { problems, type Eater } from './safety.ts'

const HOURS = 2, MAX_MEMBERS = 10, MAX_DISHES = 30
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
interface Group { code: string; host_id: string; restaurant_id: string }
interface Member extends Eater { id: string; name: string }

/**
 * One order, several people. Friends open a link, say what they cannot eat, and add dishes to the host's own cart.
 * So the host's preview, yes and limits work exactly as they always do, and a friend can never place an order.
 * Every dish must suit both the friend who picks it and the host: food on one table gets shared.
 */
export class Groups {
  constructor(private readonly db: Db, private readonly commerce: Commerce) {}

  /** Opens a group for the restaurant in the cart, or returns the one that is already open. */
  async open(host: User) {
    const { restaurant } = await this.commerce.cart(host)
    if (!restaurant) throw new AppError('cart_empty', 'Add a dish first, so your friends know which restaurant you are ordering from.')
    await this.db.tx(async sql => {
      await sql.query('SELECT 1 FROM users WHERE id=$1 FOR UPDATE', [host.id])
      const { rows: [now] } = await sql.query<Group>(`${OPEN} AND host_id=$1`, [host.id])
      if (now?.restaurant_id === restaurant.restaurant_id) return
      await this.closeIn(sql, host.id)
      await sql.query('INSERT INTO groups (code,host_id,restaurant_id) VALUES ($1,$2,$3)', [randomBytes(12).toString('base64url'), host.id, restaurant.restaurant_id])
    })
    return this.mine(host)
  }

  /** What the host sees: who joined and what they added. */
  async mine(host: User) {
    const { rows: [g] } = await this.db.query<Group>(`${OPEN} AND host_id=$1`, [host.id])
    if (!g) return { group: null }
    const { rows: members } = await this.db.query<{ name: string }>('SELECT name FROM group_members WHERE code=$1 ORDER BY joined_at', [g.code])
    return { group: { code: g.code, restaurant: this.place(g).name, members: members.map(m => m.name), added: await this.added(g.code) } }
  }

  async close(host: User) { await this.closeIn(this.db, host.id) }
  private async closeIn(sql: Sql, hostId: string) { await sql.query('UPDATE groups SET closed_at=now() WHERE host_id=$1 AND closed_at IS NULL', [hostId]) }

  /** What anyone with the link sees before joining. No address, allergies or total. */
  async look(code: string) {
    const g = await this.find(code), host = await this.host(g)
    return { host: host.name.split(' ')[0] || 'A friend', restaurant: this.place(g).name }
  }

  async join(code: string, who: { name: string } & Eater) {
    const token = `gm_${randomBytes(24).toString('base64url')}`
    await this.db.tx(async sql => {
      const g = await this.find(code, sql, true)
      const { rows: [n] } = await sql.query<{ n: number }>('SELECT count(*)::int AS n FROM group_members WHERE code=$1', [g.code])
      if (n!.n >= MAX_MEMBERS) throw new AppError('group_full', `This group already has ${MAX_MEMBERS} friends.`, 409)
      await sql.query('INSERT INTO group_members (id,code,name,diet,allergens) VALUES ($1,$2,$3,$4,$5)', [sha(token), g.code, who.name, who.diet, who.allergens])
    })
    return { token }
  }

  async menu(code: string, token: string | undefined) {
    const g = await this.find(code), me = await this.member(g, token), host = await this.host(g)
    const all = this.commerce.catalog.menu(g.restaurant_id, host.offers_enabled), fine = all.filter(d => !problems(d, me).length && !problems(d, host).length)
    return {
      ...(await this.look(code)), me: me.name, left_out: all.length - fine.length, added: await this.added(g.code, me.id),
      dishes: fine.map(d => ({ dish_id: d.id, name: d.name, price: d.price, veg_type: d.veg_type, spice_level: d.spice_level, rating: d.rating })),
    }
  }

  async add(code: string, token: string | undefined, input: { dish_id: string; quantity: number }) {
    const g = await this.find(code), me = await this.member(g, token), dish = this.commerce.catalog.dishes.get(input.dish_id)
    if (!dish || dish.restaurant_id !== g.restaurant_id) throw new AppError('dish_not_found', 'That dish is not on this menu.', 404)
    const why = problems(dish, me)
    if (why.length) throw new AppError('not_safe_for_user', `${dish.name} is not suitable for you: ${why.join(', ')}.`)
    // Runs while the host's cart is locked, so a dish can never slip in after the order is placed
    await this.commerce.addToCart(await this.host(g), { ...input, mode: 'add' }, async sql => {
      await this.find(code, sql)
      const { rows: [n] } = await sql.query<{ n: number }>('SELECT coalesce(sum(quantity),0)::int AS n FROM group_items WHERE code=$1', [g.code])
      if (n!.n + input.quantity > MAX_DISHES) throw new AppError('group_full', `Friends can add up to ${MAX_DISHES} dishes to one order.`, 409)
      await sql.query('INSERT INTO group_items (code,member_id,dish_id,quantity) VALUES ($1,$2,$3,$4)', [g.code, me.id, dish.id, input.quantity])
    }).catch(e => {
      // The host's own allergies are not the friend's business
      if (e instanceof AppError && e.code === 'not_safe_for_user') throw new AppError('not_safe_for_table', `${dish.name} does not suit everyone at the table. Pick another dish.`)
      if (e instanceof AppError && e.code === 'different_restaurant') throw new AppError('group_moved', 'The host is now ordering from another restaurant. Ask them for a new link.', 409)
      throw e
    })
    return { added: await this.added(g.code, me.id) }
  }

  /** A friend can take back only what they added themselves. */
  async remove(code: string, token: string | undefined, itemId: number) {
    const g = await this.find(code), me = await this.member(g, token)
    await this.commerce.takeBack(g.host_id, async sql => {
      await this.find(code, sql)
      const { rows: [i] } = await sql.query<{ dish_id: string; quantity: number }>('DELETE FROM group_items WHERE id=$1 AND code=$2 AND member_id=$3 RETURNING dish_id,quantity', [itemId, g.code, me.id])
      if (!i) throw new AppError('not_yours', 'You can only remove what you added.', 404)
      return i
    })
    return { added: await this.added(g.code, me.id) }
  }

  private async find(code: string, sql: Sql = this.db, lock = false): Promise<Group> {
    const { rows: [g] } = await sql.query<Group>(`${OPEN} AND code=$1${lock ? ' FOR UPDATE' : ''}`, [code])
    if (!g) throw new AppError('group_closed', 'This group order is closed. Ask your friend for a new link.', 404)
    return g
  }
  private async member(g: Group, token = ''): Promise<Member> {
    const { rows: [m] } = await this.db.query<Member>('SELECT id,name,diet,allergens FROM group_members WHERE id=$1 AND code=$2', [sha(token), g.code])
    if (!m) throw new AppError('join_first', 'Join the group order first.', 401)
    return m
  }
  /** gone: the host has taken the dish off the order since. */
  private async added(code: string, memberId?: string) {
    const { rows } = await this.db.query<{ id: number; name: string; dish_id: string; quantity: number; member_id: string; gone: boolean }>(
      'SELECT i.id,m.name,i.dish_id,i.quantity,i.member_id,c.dish_id IS NULL AS gone FROM group_items i JOIN group_members m ON m.id=i.member_id JOIN groups g ON g.code=i.code LEFT JOIN cart_items c ON c.user_id=g.host_id AND c.dish_id=i.dish_id WHERE i.code=$1 ORDER BY i.id', [code])
    return rows.map(r => ({ id: r.id, by: r.name, dish: this.commerce.catalog.dishes.get(r.dish_id)!.name, quantity: r.quantity, gone: r.gone, mine: r.member_id === memberId }))
  }
  private place(g: Group) { return this.commerce.catalog.restaurants.get(g.restaurant_id)! }
  private host(g: Group) { return this.commerce.user(g.host_id) }
}
const OPEN = `SELECT code,host_id,restaurant_id FROM groups WHERE closed_at IS NULL AND created_at > now() - interval '${HOURS} hours'`
