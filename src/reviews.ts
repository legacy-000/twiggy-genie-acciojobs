import type { Commerce } from './commerce.ts'
import type { Db } from './db.ts'
import { AppError } from './errors.ts'
import type { Member } from './partners.ts'

interface Row { order_id: string; name: string; rating: number; issues: string[]; comment: string; shared: boolean; reply: string | null; created_at: Date }

/** What customers thought. Never given to an assistant: a review is text from a stranger, and could try to give it orders. */
export class Reviews {
  constructor(private readonly db: Db, private readonly commerce: Commerce) {}

  /** For customers: only reviews whose writer agreed to share them, with a first name. */
  async open(restaurantId: string) {
    if (!this.commerce.catalog.restaurants.has(restaurantId)) throw new AppError('restaurant_not_found', 'There is no such restaurant.', 404)
    const rows = (await this.rows(restaurantId, true)).map(({ order_id: _, issues: __, shared: ___, ...r }) => r)
    return { ...(await this.scores(restaurantId)), reviews: rows }
  }
  /** For the restaurant: all of its feedback, to answer. */
  async mine(me: Member) {
    this.managerOnly(me)
    return { ...(await this.scores(me.restaurant_id)), reviews: await this.rows(me.restaurant_id, false) }
  }
  async reply(me: Member, orderId: string, text: string) {
    this.managerOnly(me)
    const { rows } = await this.db.query('UPDATE feedback f SET reply=$3 FROM orders o WHERE o.id=f.order_id AND f.order_id=$1 AND o.restaurant_id=$2 RETURNING f.order_id', [orderId, me.restaurant_id, text])
    if (!rows.length) throw new AppError('review_not_found', 'Your restaurant has no such review.', 404)
    await this.db.query("INSERT INTO audit_log (at,event,order_id,role,staff_id) VALUES ($1,'review_answered',$2,$3,$4)", [this.commerce.now(), orderId, me.role, me.id])
  }

  private async rows(restaurantId: string, shared: boolean) {
    const { rows } = await this.db.query<Row>(`SELECT f.order_id,split_part(u.name,' ',1) AS name,f.rating,f.issues,f.comment,f.shared,f.reply,f.created_at FROM feedback f JOIN orders o ON o.id=f.order_id JOIN users u ON u.id=o.user_id
      WHERE o.restaurant_id=$1 AND u.email IS NOT NULL ${shared ? 'AND f.shared' : ''} ORDER BY f.created_at DESC LIMIT 20`, [restaurantId])
    return rows.map(r => ({ ...r, name: r.name || 'Customer', created_at: r.created_at.toISOString() }))
  }
  private async scores(restaurantId: string) {
    const { rows: [all] } = await this.db.query<{ average: number | null; count: number }>('SELECT round(avg(f.rating),1)::float8 AS average,count(*)::int AS count FROM feedback f JOIN orders o ON o.id=f.order_id JOIN users u ON u.id=o.user_id WHERE o.restaurant_id=$1 AND u.email IS NOT NULL', [restaurantId])
    const { rows: dishes } = await this.db.query<{ dish_id: string; name: string; average: number; count: number }>('SELECT d.id AS dish_id,d.name,round(avg(r.stars),1)::float8 AS average,count(*)::int AS count FROM dish_ratings r JOIN dishes d ON d.id=r.dish_id WHERE d.restaurant_id=$1 GROUP BY d.id ORDER BY average DESC,count DESC,d.id', [restaurantId])
    return { ...all!, dishes }
  }
  private managerOnly(me: Member) { if (me.role !== 'manager') throw new AppError('managers_only', 'Only the manager can see reviews.', 403) }
}
