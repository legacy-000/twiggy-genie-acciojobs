import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import { mkdirSync, readFileSync } from 'node:fs'

export interface Sql {
  query<T = any>(text: string, params?: unknown[]): Promise<{ rows: T[] }>
}
export interface Db extends Sql {
  /** Runs fn in one transaction; any throw rolls everything back. */
  tx<T>(fn: (sql: Sql) => Promise<T>): Promise<T>
  close(): Promise<void>
}

/** Postgres when given a URL, otherwise an embedded Postgres (in memory when dir is omitted). */
export async function openDb(url?: string, dir?: string): Promise<Db> {
  const db = url ? connect(url) : await embed(dir)
  await db.tx(migrate)
  return db
}

function connect(url: string): Db {
  const pool = new pg.Pool({ connectionString: url, max: 10, connectionTimeoutMillis: 10_000 })
  pool.on('error', e => console.error('database connection lost:', e.message))
  return {
    query: (t, p) => pool.query(t, p as any[]) as any,
    async tx(fn) {
      const c = await pool.connect()
      try {
        await c.query('BEGIN')
        const out = await fn({ query: (t, p) => c.query(t, p as any[]) as any })
        await c.query('COMMIT')
        return out
      } catch (e) {
        await c.query('ROLLBACK').catch(() => {})
        throw e
      } finally {
        c.release()
      }
    },
    close: () => pool.end(),
  }
}

async function embed(dir?: string): Promise<Db> {
  if (dir) mkdirSync(dir, { recursive: true })
  const lite = await PGlite.create(dir ?? 'memory://')
  return {
    query: (t, p) => lite.query(t, p as any[]) as any,
    tx: fn => lite.transaction(t => fn({ query: (q, p) => t.query(q, p as any[]) as any })) as any,
    close: () => lite.close(),
  }
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS restaurants (
    id text PRIMARY KEY, name text NOT NULL, city text NOT NULL, cuisine text NOT NULL,
    description text NOT NULL, lat float8 NOT NULL, lng float8 NOT NULL, rating float8 NOT NULL,
    open_hours text NOT NULL, is_open boolean NOT NULL, price_band int NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS dishes (
    id text PRIMARY KEY, restaurant_id text NOT NULL REFERENCES restaurants, name text NOT NULL,
    veg_type text NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')), jain_friendly boolean NOT NULL,
    spice_level int NOT NULL, allergens text[] NOT NULL, price int NOT NULL CHECK (price > 0),
    prep_minutes int NOT NULL, rating float8 NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS dishes_restaurant ON dishes (restaurant_id)`,
  // Our own sample offers: the dataset has none
  `CREATE TABLE IF NOT EXISTS offers (
    restaurant_id text PRIMARY KEY REFERENCES restaurants, percent int NOT NULL CHECK (percent BETWEEN 1 AND 90),
    min_subtotal int NOT NULL, max_discount int NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS users (
    id uuid PRIMARY KEY, email text UNIQUE, password_hash text, name text NOT NULL DEFAULT '',
    diet text NOT NULL CHECK (diet IN ('veg','eggetarian','nonveg','jain')), allergens text[] NOT NULL DEFAULT '{}',
    city text NOT NULL, address text NOT NULL, lat float8 NOT NULL, lng float8 NOT NULL,
    budget int CHECK (budget > 0), offers_enabled boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS tokens (
    hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('session','mcp')), expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS tokens_user ON tokens (user_id)`,
  `CREATE TABLE IF NOT EXISTS cart_items (
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, dish_id text NOT NULL REFERENCES dishes,
    quantity int NOT NULL CHECK (quantity BETWEEN 1 AND 50), added_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, dish_id))`,
  // One row per confirmation id. fingerprint pins the exact cart, prices and address the user was shown
  `CREATE TABLE IF NOT EXISTS confirmations (
    id text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, fingerprint text NOT NULL,
    step int NOT NULL CHECK (step IN (1,2)), expires_at timestamptz NOT NULL, used_at timestamptz)`,
  `CREATE TABLE IF NOT EXISTS orders (
    id text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    confirmation_id text NOT NULL UNIQUE REFERENCES confirmations, restaurant_id text NOT NULL REFERENCES restaurants,
    subtotal int NOT NULL, discount int NOT NULL, total int NOT NULL, address text NOT NULL, eta_minutes int NOT NULL,
    placed_at timestamptz NOT NULL, accepted_at timestamptz NOT NULL, preparing_at timestamptz NOT NULL,
    out_at timestamptz NOT NULL, delivered_at timestamptz NOT NULL, cancelled_at timestamptz)`,
  `CREATE INDEX IF NOT EXISTS orders_user ON orders (user_id, placed_at DESC)`,
  `CREATE TABLE IF NOT EXISTS order_items (
    order_id text NOT NULL REFERENCES orders ON DELETE CASCADE, dish_id text NOT NULL REFERENCES dishes,
    name text NOT NULL, unit_price int NOT NULL, quantity int NOT NULL, PRIMARY KEY (order_id, dish_id))`,
  `CREATE TABLE IF NOT EXISTS feedback (
    order_id text PRIMARY KEY REFERENCES orders ON DELETE CASCADE, rating int NOT NULL CHECK (rating BETWEEN 1 AND 5),
    issues text[] NOT NULL DEFAULT '{}', comment text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now())`,
  // Where the order goes, so the rider can be drawn. Older orders have none
  `ALTER TABLE orders ADD COLUMN IF NOT EXISTS lat float8, ADD COLUMN IF NOT EXISTS lng float8`,
  `CREATE TABLE IF NOT EXISTS complaints (
    id text PRIMARY KEY, order_id text NOT NULL REFERENCES orders ON DELETE CASCADE, issue text NOT NULL,
    details text NOT NULL DEFAULT '', created_at timestamptz NOT NULL, UNIQUE (order_id, issue))`,
  // Group orders: friends add to the host's own cart. member id = hash of the friend's token
  `CREATE TABLE IF NOT EXISTS groups (
    code text PRIMARY KEY, host_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, restaurant_id text NOT NULL REFERENCES restaurants,
    created_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS one_open_group ON groups (host_id) WHERE closed_at IS NULL`,
  `CREATE TABLE IF NOT EXISTS group_members (
    id text PRIMARY KEY, code text NOT NULL REFERENCES groups ON DELETE CASCADE, name text NOT NULL,
    diet text NOT NULL CHECK (diet IN ('veg','eggetarian','nonveg','jain')), allergens text[] NOT NULL, joined_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS group_items (
    id serial PRIMARY KEY, code text NOT NULL REFERENCES groups ON DELETE CASCADE, member_id text NOT NULL REFERENCES group_members ON DELETE CASCADE,
    dish_id text NOT NULL REFERENCES dishes, quantity int NOT NULL CHECK (quantity > 0))`,
  // Assistants that connect by login, and the requests waiting for a yes. Only a hash of the one-time code is kept
  `CREATE TABLE IF NOT EXISTS oauth_clients (id text PRIMARY KEY, data jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS oauth_requests (
    id text PRIMARY KEY, client_id text NOT NULL REFERENCES oauth_clients ON DELETE CASCADE, redirect_uri text NOT NULL, challenge text NOT NULL, state text,
    user_id uuid REFERENCES users ON DELETE CASCADE, code_hash text UNIQUE, expires_at timestamptz NOT NULL)`,
  // The restaurant's side. Separate from users, so a staff login can never act as a customer
  `CREATE TABLE IF NOT EXISTS staff (
    id uuid PRIMARY KEY, email text NOT NULL UNIQUE, password_hash text NOT NULL, name text NOT NULL, role text NOT NULL CHECK (role IN ('manager','rider','admin')),
    restaurant_id text REFERENCES restaurants, CHECK ((role='admin') = (restaurant_id IS NULL)), invite text UNIQUE, created_at timestamptz NOT NULL DEFAULT now())`,
  // A rider may work alone: then their area says which orders are near. Both lines, so that an older database gets the new rule
  `ALTER TABLE staff ADD COLUMN IF NOT EXISTS city text, ADD COLUMN IF NOT EXISTS lat float8, ADD COLUMN IF NOT EXISTS lng float8`,
  `ALTER TABLE staff DROP CONSTRAINT IF EXISTS staff_check, DROP CONSTRAINT IF EXISTS staff_place,
    ADD CONSTRAINT staff_place CHECK (CASE role WHEN 'admin' THEN restaurant_id IS NULL WHEN 'manager' THEN restaurant_id IS NOT NULL ELSE restaurant_id IS NOT NULL OR (city IS NOT NULL AND lat IS NOT NULL AND lng IS NOT NULL) END)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS one_manager ON staff (restaurant_id) WHERE role='manager'`,
  `CREATE TABLE IF NOT EXISTS staff_tokens (hash text PRIMARY KEY, staff_id uuid NOT NULL REFERENCES staff ON DELETE CASCADE, expires_at timestamptz NOT NULL)`,
  `ALTER TABLE orders ADD COLUMN IF NOT EXISTS live_eta timestamptz`,
  // The primary key is what makes "one rider per order" true, whatever the code does
  `CREATE TABLE IF NOT EXISTS deliveries (
    order_id text PRIMARY KEY REFERENCES orders ON DELETE CASCADE, rider_id uuid NOT NULL REFERENCES staff, pickup_code text NOT NULL, drop_code text NOT NULL,
    tries int NOT NULL DEFAULT 0, taken_at timestamptz NOT NULL, picked_up_at timestamptz, delivered_at timestamptz)`,
  // Where the rider's phone was last. Kept only while they carry the food
  `ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS seen_lat float8, ADD COLUMN IF NOT EXISTS seen_lng float8, ADD COLUMN IF NOT EXISTS seen_at timestamptz`,
  `UPDATE deliveries SET seen_lat=NULL,seen_lng=NULL,seen_at=NULL WHERE seen_at < now() - interval '1 day'`,
  `CREATE INDEX IF NOT EXISTS deliveries_rider ON deliveries (rider_id)`,
  // Who did what, and when. Rows can be added, never changed or removed, not even by our own code
  `CREATE TABLE IF NOT EXISTS audit_log (
    id bigserial PRIMARY KEY, at timestamptz NOT NULL, event text NOT NULL, order_id text, role text NOT NULL, staff_id uuid)`,
  `CREATE INDEX IF NOT EXISTS audit_order ON audit_log (order_id, id)`,
  `CREATE OR REPLACE FUNCTION audit_is_final() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'the audit log cannot be changed'; END $$`,
  `CREATE OR REPLACE TRIGGER audit_is_final BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_is_final()`,
  `CREATE OR REPLACE FUNCTION audit_order() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF TG_OP = 'INSERT' THEN INSERT INTO audit_log (at,event,order_id,role) VALUES (NEW.placed_at,'placed',NEW.id,'customer');
    ELSIF OLD.cancelled_at IS NULL AND NEW.cancelled_at IS NOT NULL THEN INSERT INTO audit_log (at,event,order_id,role) VALUES (NEW.cancelled_at,'cancelled',NEW.id,'customer'); END IF;
    RETURN NULL; END $$`,
  `CREATE OR REPLACE TRIGGER audit_order AFTER INSERT OR UPDATE OF cancelled_at ON orders FOR EACH ROW EXECUTE FUNCTION audit_order()`,
  // Google logins: an account has a password, a Google id, or neither (test accounts)
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub text UNIQUE`,
  `ALTER TABLE staff ADD COLUMN IF NOT EXISTS google_sub text UNIQUE`,
  `ALTER TABLE staff ALTER COLUMN password_hash DROP NOT NULL`,
  `CREATE INDEX IF NOT EXISTS orders_restaurant ON orders (restaurant_id, placed_at DESC)`,
  // A restaurant's own dishes. Removing one only hides it, because old orders still point to it
  `ALTER TABLE dishes ADD COLUMN IF NOT EXISTS added boolean NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS removed_at timestamptz`,
  `ALTER TABLE offers ADD COLUMN IF NOT EXISTS dish_ids text[]`,
  `ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS detail text`,
  `ALTER TABLE feedback ADD COLUMN IF NOT EXISTS shared boolean NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS reply text`,
  `CREATE TABLE IF NOT EXISTS dish_ratings (
    order_id text NOT NULL REFERENCES orders ON DELETE CASCADE, dish_id text NOT NULL REFERENCES dishes, stars int NOT NULL CHECK (stars BETWEEN 1 AND 5), PRIMARY KEY (order_id, dish_id))`,
  `CREATE TABLE IF NOT EXISTS places (
    id serial PRIMARY KEY, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, label text NOT NULL, city text NOT NULL, address text NOT NULL,
    lat float8 NOT NULL, lng float8 NOT NULL, UNIQUE (user_id, label))`,
  // Genie's conversation, and the preview waiting for a yes
  `CREATE TABLE IF NOT EXISTS chats (
    user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE, messages jsonb NOT NULL, gate jsonb,
    updated_at timestamptz NOT NULL DEFAULT now())`,
]

const DATA = new URL('../data/twiggy_genie_v1/', import.meta.url)
const load = (f: string) => JSON.parse(readFileSync(new URL(f, DATA), 'utf8')) as any[]

async function migrate(sql: Sql) {
  await sql.query('SELECT pg_advisory_xact_lock(7462)') // two instances starting together take turns
  for (const s of SCHEMA) await sql.query(s)
  const { rows } = await sql.query<{ n: number }>('SELECT count(*)::int AS n FROM dishes')
  if (rows[0]!.n > 0) return
  const restaurants = load('restaurants.json')
  await insert(sql, 'restaurants', restaurants, ['id', 'name', 'city', 'cuisine', 'description', 'lat', 'lng', 'rating', 'open_hours', 'is_open', 'price_band'])
  await insert(sql, 'dishes', load('dishes.json'), ['id', 'restaurant_id', 'name', 'veg_type', 'jain_friendly', 'spice_level', 'allergens', 'price', 'prep_minutes', 'rating'])
  await insert(sql, 'offers', sampleOffers(restaurants), ['restaurant_id', 'percent', 'min_subtotal', 'max_discount'])
}

async function insert(sql: Sql, table: string, rows: any[], cols: string[]) {
  for (let i = 0; i < rows.length; i += 250) {
    const chunk = rows.slice(i, i + 250)
    const marks = chunk.map((_, r) => `(${cols.map((_, c) => `$${r * cols.length + c + 1}`).join(',')})`)
    await sql.query(`INSERT INTO ${table} (${cols.join(',')}) VALUES ${marks.join(',')}`, chunk.flatMap(row => cols.map(c => row[c])))
  }
}

/** The five offers shown in the approved design, then a repeating pattern over every third open restaurant. */
function sampleOffers(restaurants: any[]) {
  const offer = (restaurant_id: string, percent: number, min_subtotal: number, max_discount: number) =>
    ({ restaurant_id, percent, min_subtotal, max_discount })
  const shown = [offer('R085', 20, 500, 120), offer('R109', 30, 200, 80), offer('R073', 25, 400, 150), offer('R031', 25, 250, 75), offer('R019', 15, 400, 100)]
  const pattern: [number, number, number][] = [[20, 500, 120], [15, 400, 100], [25, 300, 90]]
  const rest = restaurants.filter(r => r.is_open && r.city !== 'Bengaluru').filter((_, i) => i % 3 === 0)
    .map((r, i) => offer(r.id, ...pattern[i % 3]!))
  return [...shown, ...rest]
}
