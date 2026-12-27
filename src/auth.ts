import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto'
import { z } from 'zod'
import { CITIES, distanceKm, readCity } from './catalog.ts'
import { USER_COLUMNS, type User } from './commerce.ts'
import type { Db } from './db.ts'
import { AppError } from './errors.ts'
import type { GoogleUser } from './google.ts'
import { ALLERGENS, DIETS, readAllergens } from './safety.ts'

const DAYS = 86_400_000
const LIFETIME = { session: 14 * DAYS, mcp: 30 * DAYS }
export type TokenKind = keyof typeof LIFETIME

const city = z.string().max(60).transform((v, ctx) => {
  const c = readCity(v)
  if (!c) ctx.addIssue({ code: 'custom', message: `Twiggy delivers in ${Object.keys(CITIES).join(', ')}.` })
  return c ?? ''
})
// An allergy we cannot check is refused: accepting it would promise safety we cannot deliver
const allergens = z.array(z.string().max(40)).max(20).transform((v, ctx) => {
  const { allergens, unknown } = readAllergens(v)
  if (unknown.length) ctx.addIssue({ code: 'custom', message: `Twiggy cannot check dishes for ${unknown.join(', ')}. It can check: ${ALLERGENS.join(', ')}.` })
  return allergens
})
const diet = z.preprocess(v => (typeof v === 'string' ? v.trim().toLowerCase().replace(/^(vegetarian)$/, 'veg').replace(/^non[-_ ]?veg(etarian)?$/, 'nonveg') : v), z.enum(DIETS))
const budget = z.number().int().positive().max(100_000).nullable()

export const EvalProfile = z.object({ diet, allergens: allergens.default([]), city, budget: budget.optional() })
export const ProfileFields = {
  name: z.string().trim().max(80), diet, allergens, city, address: z.string().trim().min(5).max(300),
  lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), budget,
}
export const JoinGroup = z.object({ name: z.string().trim().min(1).max(40), diet, allergens: allergens.default([]) })
export const SignUp = z.object({
  email: z.email().max(200).transform(e => e.toLowerCase()), password: z.string().min(8).max(200),
  ...ProfileFields, name: ProfileFields.name.default(''), allergens: allergens.default([]),
  lat: ProfileFields.lat.optional(), lng: ProfileFields.lng.optional(), budget: budget.default(null),
})
export const GoogleProfile = SignUp.omit({ email: true, password: true })
export const LogIn = z.object({ email: z.string().max(200).transform(e => e.trim().toLowerCase()), password: z.string().max(200) })
export const ProfileChange = z.object(ProfileFields).partial()

/** Public on purpose, and listed in the README: shared logins for reviewers, holding nothing private. */
export const DEMO = { password: 'twiggy-demo', logins: [
  { email: 'veg@demo.test', name: 'Asha Demo', diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 },
  { email: 'nonveg@demo.test', name: 'Ravi Demo', diet: 'nonveg', allergens: [], city: 'Hyderabad', budget: null },
] }

const COST: ScryptOptions = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }
const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((ok, no) => scrypt(password, salt, 32, COST, (e, key) => (e ? no(e) : ok(key))))
export async function hashPassword(password: string) {
  const salt = randomBytes(16)
  return `${salt.toString('base64')}.${(await derive(password, salt)).toString('base64')}`
}
export async function checkPassword(password: string, stored: string) {
  const [salt, key] = stored.split('.').map(x => Buffer.from(x, 'base64'))
  return timingSafeEqual(await derive(password, salt!), key!)
}
export const DUMMY = await hashPassword(randomBytes(12).toString('hex'))
export const sha = (token: string) => createHash('sha256').update(token).digest('hex')

class Taken extends Error {}

export class Auth {
  constructor(private readonly db: Db) {}

  async signUp(input: z.output<typeof SignUp>): Promise<User> {
    const password = await hashPassword(input.password)
    const user = await this.insert({ ...input, ...point(input.city, input.lat, input.lng), offers: true }, input.email, password)
    if (!user) throw new AppError('email_taken', 'An account with this email already exists. Log in instead.', 409)
    return user
  }

  async logIn(input: z.output<typeof LogIn>): Promise<User> {
    const { rows: [u] } = await this.db.query<User & { password_hash: string }>(`SELECT ${USER_COLUMNS},password_hash FROM users WHERE email=$1`, [input.email])
    // Hash even when the email is unknown, so response time does not reveal which emails exist
    const ok = await checkPassword(input.password, u?.password_hash ?? DUMMY)
    if (!u || !ok) throw new AppError('wrong_login', 'That email and password do not match.', 401)
    const { password_hash: _, ...user } = u
    return user
  }

  /**
   * Finds or creates the account behind a verified Google login. Without a profile a new person gets no user back: diet and address are needed first.
   * Emails are not verified at sign-up, so an account with a password may have been opened by someone else in this person's name. The two are never joined.
   * The real owner can start afresh instead: the old account loses the email, its password and its logins, and neither person sees the other's orders.
   */
  async google(g: GoogleUser, profile?: z.output<typeof GoogleProfile>, replace = false): Promise<{ user?: User; replaces?: boolean }> {
    const find = async () => (await this.db.query<User>(`SELECT ${USER_COLUMNS} FROM users WHERE google_sub=$1`, [g.sub])).rows[0]
    const known = await find()
    if (known) return { user: known }
    const { rows: [old] } = await this.db.query<{ id: string; password: boolean }>('SELECT id, password_hash IS NOT NULL AS password FROM users WHERE email=$1', [g.email])
    if (old && !(old.password && g.owns)) throw new AppError('email_taken', 'This email already has a Twiggy account. Log in with its password instead.', 409)
    if (!profile || (old && !replace)) return { replaces: !!old }
    const user = await this.db.tx(async sql => {
      if (old) {
        await sql.query('UPDATE users SET email=NULL,password_hash=NULL WHERE id=$1', [old.id])
        for (const table of ['tokens', 'oauth_requests', 'places', 'chats', 'cart_items']) await sql.query(`DELETE FROM ${table} WHERE user_id=$1`, [old.id])
      }
      const made = await this.insert({ ...profile, name: profile.name || g.name, ...point(profile.city, profile.lat, profile.lng), offers: true }, g.email, null, g.sub, sql)
      if (!made) throw new Taken() // undoes the change to the old account too
      return made
    }).catch(e => { if (!(e instanceof Taken)) throw e }) ?? await find()
    if (!user) throw new AppError('email_taken', 'This email is already registered. Log in instead.', 409)
    return { user }
  }

  /** A throwaway account for automated tests. It pays list prices, so totals can be checked against the dataset. */
  async evalUser(p: z.output<typeof EvalProfile>): Promise<User> {
    return (await this.insert({ name: 'Test user', diet: p.diet, allergens: p.allergens, city: p.city, address: `City centre, ${p.city}`, ...point(p.city), budget: p.budget ?? null, offers: false }))!
  }

  /** Runs at every start, so a profile that a visitor changed goes back to what the README says. */
  async seedDemo() {
    for (const { email, ...d } of DEMO.logins) {
      const p = { ...d, address: `City centre, ${d.city}`, ...point(d.city), offers: true }
      if (await this.insert(p, email, await hashPassword(DEMO.password))) continue
      await this.db.query('UPDATE users SET name=$2,diet=$3,allergens=$4,city=$5,address=$6,lat=$7,lng=$8,budget=$9 WHERE email=$1', [email, p.name, p.diet, p.allergens, p.city, p.address, p.lat, p.lng, p.budget])
      await this.db.query('DELETE FROM places WHERE user_id=(SELECT id FROM users WHERE email=$1)', [email])
    }
  }

  private async insert(p: { name: string; diet: string; allergens: string[]; city: string; address: string; lat: number; lng: number; budget: number | null; offers: boolean }, email: string | null = null, password: string | null = null, sub: string | null = null, sql: Pick<Db, 'query'> = this.db) {
    const { rows } = await sql.query<User>(
      `INSERT INTO users (id,email,password_hash,name,diet,allergens,city,address,lat,lng,budget,offers_enabled,google_sub)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT DO NOTHING RETURNING ${USER_COLUMNS}`,
      [randomUUID(), email, password, p.name, p.diet, p.allergens, p.city, p.address, p.lat, p.lng, p.budget, p.offers, sub])
    return rows[0]
  }

  async find(id: string): Promise<User> {
    return (await this.db.query<User>(`SELECT ${USER_COLUMNS} FROM users WHERE id=$1`, [id])).rows[0]!
  }

  async updateProfile(user: User, change: z.output<typeof ProfileChange>): Promise<User> {
    if (change.city && change.city !== user.city && !change.address) throw new AppError('address_needed', 'Give a new address along with the new city.')
    const next = { ...user, ...change }
    // A new address without coordinates falls back to the city centre instead of keeping the old location
    const spot = change.address || change.city || change.lat !== undefined || change.lng !== undefined ? point(next.city, change.lat, change.lng) : user
    const { rows } = await this.db.query<User>(
      `UPDATE users SET name=$2,diet=$3,allergens=$4,city=$5,address=$6,lat=$7,lng=$8,budget=$9 WHERE id=$1 RETURNING ${USER_COLUMNS}`,
      [user.id, next.name, next.diet, next.allergens, next.city, next.address, spot.lat, spot.lng, next.budget])
    return rows[0]!
  }

  /** The token itself is shown once and never stored. */
  async issueToken(userId: string, kind: TokenKind, lifetime = LIFETIME[kind]) {
    const token = `tg_${kind}_${randomBytes(32).toString('base64url')}`, expires = new Date(Date.now() + lifetime)
    await this.db.query('INSERT INTO tokens (hash,user_id,kind,expires_at) VALUES ($1,$2,$3,$4)', [sha(token), userId, kind, expires])
    return { token, expires_at: expires.toISOString() }
  }

  async userFor(token: string | undefined, kinds: TokenKind[]): Promise<User | undefined> {
    if (!token || token.length > 200) return
    const cols = USER_COLUMNS.split(',').map(c => `u.${c}`).join(',')
    const { rows } = await this.db.query<User>(`SELECT ${cols} FROM tokens t JOIN users u ON u.id=t.user_id WHERE t.hash=$1 AND t.kind = ANY($2) AND t.expires_at>now()`, [sha(token), kinds])
    return rows[0]
  }

  async revoke(token: string) { await this.db.query('DELETE FROM tokens WHERE hash=$1', [sha(token)]) }
  async revokeAll(userId: string, kind: TokenKind) { await this.db.query('DELETE FROM tokens WHERE user_id=$1 AND kind=$2', [userId, kind]) }
}

export function point(cityName: string, lat?: number, lng?: number) {
  const centre = CITIES[cityName]!
  if (lat === undefined || lng === undefined) return centre
  if (distanceKm(centre, { lat, lng }) > 60) throw new AppError('address_outside_city', `That location is not in ${cityName}.`)
  return { lat, lng }
}
