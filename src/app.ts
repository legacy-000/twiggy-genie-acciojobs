import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { LanguageModel } from 'ai'
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express'
import { z } from 'zod'
import { Auth, EvalProfile, GoogleProfile, JoinGroup, LogIn, point, ProfileChange, SignUp, type TokenKind } from './auth.ts'
import { Commerce, ISSUES, MAX_QUANTITY, type User } from './commerce.ts'
import type { Db } from './db.ts'
import { Deliveries } from './deliveries.ts'
import { AppError } from './errors.ts'
import { Google } from './google.ts'
import { Genie } from './genie.ts'
import { Groups } from './group.ts'
import { Kitchen, NewDish, NewOffer } from './kitchen.ts'
import { createMcpServer } from './mcp.ts'
import { OAuth } from './oauth.ts'
import { GoogleStaff, Partners, RegisterRestaurant, RegisterRider, RiderArea, type Login, type Member, type Staff } from './partners.ts'
import { NewPlace, Places, readMapsLink } from './places.ts'
import { Reviews } from './reviews.ts'

const COOKIE = 'twiggy_session'
const WEB = fileURLToPath(new URL('../web/dist', import.meta.url))

export function createApp(db: Db, commerce: Commerce, model?: LanguageModel, publicUrl = 'http://localhost:3000', google?: Google) {
  const deliveries = new Deliveries(db, commerce), auth = new Auth(db), genie = new Genie(db, commerce, auth, model), app = express()
  app.disable('x-powered-by')
  app.set('trust proxy', 1) // Render puts one proxy in front of us
  app.use((_req, res, next) => { res.set({ 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin' }); next() })
  app.use(express.json({ limit: '100kb' }))

  const bearer = (req: Request) => /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1]
  const cookie = (req: Request, name = COOKIE) => req.headers.cookie?.split(/;\s*/).find(c => c.startsWith(`${name}=`))?.slice(name.length + 1)
  const setCookie = (req: Request, res: Response, token: string, maxAge: number) =>
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: req.secure, maxAge, path: '/' })
  const signedIn = (kinds: TokenKind[]): RequestHandler => async (req, res, next) => {
    const user = await auth.userFor(bearer(req) ?? cookie(req), kinds)
    if (!user) throw new AppError('unauthorized', 'Log in first.', 401)
    res.locals.user = user
    next()
  }
  /** Changing a profile or issuing tokens needs the web session: an assistant's token cannot switch off an allergy. */
  const session = signedIn(['session']), anyone = signedIn(['session', 'mcp'])
  const me = (res: Response) => res.locals.user as User

  // Does not touch the database: constant health checks would stop Neon from ever sleeping and use up its free hours
  app.get('/healthz', (_req, res) => { res.json({ ok: true }) })

  // ---- assistants that connect by login instead of a pasted token ----
  const origin = new URL(publicUrl).origin, oauth = new OAuth(db, auth, origin)
  // Hosted assistants register for all their users from a few addresses, so the SDK's 20 an hour is too low
  app.use(mcpAuthRouter({ provider: oauth, issuerUrl: new URL(origin), resourceServerUrl: new URL('/mcp', origin), resourceName: 'Twiggy', clientRegistrationOptions: { rateLimit: { max: 200 } } }) as unknown as RequestHandler)
  app.get('/api/oauth/:id', session, async (req, res) => { res.json(await oauth.describe(String(req.params.id))) })
  app.post('/api/oauth/:id', session, async (req, res) => { res.json(await oauth.answer(me(res), String(req.params.id), z.object({ allow: z.boolean() }).parse(req.body).allow)) })

  if (existsSync(WEB)) app.use(express.static(WEB))
  else app.get('/', (_req, res) => { res.json({ name: 'Twiggy Genie', mcp: '/mcp', get_a_test_token: 'POST /api/eval/token' }) })

  // ---- accounts ----
  const byIp = (req: Request) => req.ip ?? ''
  const startSession = async (req: Request, res: Response, user: User) => {
    setCookie(req, res, (await auth.issueToken(user.id, 'session')).token, 14 * 86_400_000)
    res.json({ user })
  }
  app.post('/api/auth/signup', limit(20, byIp), async (req, res) => startSession(req, res.status(201), await auth.signUp(SignUp.parse(req.body))))
  app.post('/api/auth/login', limit(20, byIp), async (req, res) => startSession(req, res, await auth.logIn(LogIn.parse(req.body))))
  // ---- Google login, when a client id is set. The profile comes along only the first time ----
  const Credential = z.object({ credential: z.string().max(4000) })
  const googleUser = (req: Request) => {
    if (!google) throw new AppError('google_off', 'Google login is not set up here.', 404)
    return google.verify(Credential.parse(req.body).credential)
  }
  app.get('/api/config', (_req, res) => { res.json({ google_client_id: google?.clientId ?? null }) })
  app.post('/api/auth/google', limit(20, byIp), async (req, res) => {
    const g = await googleUser(req), { user, replaces } = await auth.google(g, GoogleProfile.optional().parse(req.body.profile), req.body.replace === true)
    if (user) await startSession(req, res, user)
    else res.json({ needs_profile: true, email: g.email, name: g.name, replaces })
  })
  app.post('/api/auth/logout', session, async (req, res) => {
    await auth.revoke((bearer(req) ?? cookie(req))!)
    res.clearCookie(COOKIE, { path: '/' }).status(204).end()
  })
  app.get('/api/me', anyone, (_req, res) => { res.json({ user: me(res) }) })
  app.patch('/api/me', session, async (req, res) => { res.json({ user: await auth.updateProfile(me(res), ProfileChange.parse(req.body)) }) })
  // ---- saved addresses. Web session only, so an assistant's token cannot read them ----
  const places = new Places(db)
  app.get('/api/me/places', session, async (_req, res) => { res.json({ places: await places.list(me(res)) }) })
  app.post('/api/me/places', session, async (req, res) => { res.status(201).json({ places: await places.save(me(res), NewPlace.parse(req.body)) }) })
  app.delete('/api/me/places/:id', session, async (req, res) => { res.json({ places: await places.remove(me(res), z.coerce.number().int().min(1).max(2 ** 31 - 1).parse(req.params.id)) }) })
  // Also needed while signing up, so it works without a login
  app.post('/api/maps-link', limit(20, byIp), async (req, res) => { res.json(await readMapsLink(z.object({ url: z.string().max(2000) }).parse(req.body).url)) })
  app.post('/api/me/mcp-token', session, async (_req, res) => { res.status(201).json(await auth.issueToken(me(res).id, 'mcp')) })
  app.delete('/api/me/mcp-tokens', session, async (_req, res) => { await auth.revokeAll(me(res).id, 'mcp'); res.status(204).end() })

  // Public on purpose: the brief's automated tests need it. Each call makes its own empty account
  app.post('/api/eval/token', limit(300, byIp), async (req, res) => {
    const user = await auth.evalUser(EvalProfile.parse(req.body))
    res.json(await auth.issueToken(user.id, 'mcp'))
  })

  // ---- commerce ----
  const flag = z.enum(['true', 'false']).transform(v => v === 'true')
  const Search = z.object({
    query: z.string().max(100), cuisine: z.string().max(40), veg_only: flag, include_closed: flag,
    max_price: z.coerce.number().positive(), min_spice: z.coerce.number().min(0).max(5), max_spice: z.coerce.number().min(0).max(5),
    min_rating: z.coerce.number().min(0).max(5), max_eta_minutes: z.coerce.number().positive(),
    sort: z.enum(['rating', 'eta', 'price']), limit: z.coerce.number().int().min(1).max(50),
  }).partial()
  const CartChange = z.object({
    dish_id: z.string().max(20), quantity: z.number().int().min(0).max(MAX_QUANTITY).default(1),
    mode: z.enum(['add', 'set']).default('add'), replace_cart: z.boolean().default(false),
  })
  const Feedback = z.object({ rating: z.number().int().min(1).max(5), issues: z.array(z.enum(ISSUES)).max(6).default([]), comment: z.string().max(1000).default(''), dishes: z.array(z.object({ dish_id: z.string().max(20), stars: z.number().int().min(1).max(5) })).max(50).default([]), share: z.boolean().default(false) })
  const reviews = new Reviews(db, commerce)
  const id = (req: Request) => String(req.params.id)
  app.get('/api/restaurants', anyone, (req, res) => { res.json(commerce.search(me(res), Search.parse(req.query))) })
  app.get('/api/restaurants/:id/menu', anyone, (req, res) => { res.json(commerce.menu(me(res), id(req))) })
  app.get('/api/restaurants/:id/reviews', session, async (req, res) => { res.json(await reviews.open(id(req))) })
  app.get('/api/cart', anyone, async (_req, res) => { res.json(await commerce.cart(me(res))) })
  app.post('/api/cart/items', anyone, async (req, res) => { res.json(await commerce.addToCart(me(res), CartChange.parse(req.body))) })
  app.post('/api/cart/preview', anyone, async (_req, res) => { res.json(await commerce.preview(me(res))) })
  app.get('/api/orders', anyone, async (_req, res) => { res.json({ orders: await commerce.orders(me(res)) }) })
  app.post('/api/orders', anyone, async (req, res) => { res.json(await commerce.place(me(res), z.object({ confirmation_id: z.string().max(100) }).parse(req.body).confirmation_id)) })
  app.get('/api/orders/:id', anyone, async (req, res) => { res.json(await commerce.track(me(res), id(req))) })
  // Server-sent events: the order now, then again whenever something about it changes. Cancelling from another assistant shows up too
  app.get('/api/orders/:id/events', session, limit(60, (_req, res) => me(res).id), async (req, res) => {
    const user = me(res), look = async (orderId: string) => ({ ...(await commerce.track(user, orderId)), delivery: await deliveries.forCustomer(user, orderId), arrival: await deliveries.arrival(user, orderId) }), first = await look(id(req))
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' }).flushHeaders()
    const ends = Date.now() + 20 * 60_000 // then the browser reconnects by itself, which checks the login again
    let sent = ''
    for (let order = first; !res.destroyed; ) {
      const now = JSON.stringify(order)
      res.write(now === sent ? ': still here\n\n' : `data: ${now}\n\n`)
      sent = now
      if (order.status === 'DELIVERED' || order.status === 'CANCELLED' || Date.now() > ends) break
      await new Promise(ok => setTimeout(ok, 1500))
      order = await look(first.order_id).catch(() => order) // a database hiccup is retried on the next round
    }
    res.end()
  })
  app.post('/api/orders/:id/cancel', anyone, async (req, res) => { res.json(await commerce.cancel(me(res), id(req))) })
  app.post('/api/orders/:id/feedback', anyone, async (req, res) => { res.json(await commerce.feedback(me(res), { order_id: id(req), ...Feedback.parse(req.body) })) })

  // ---- group orders: the host's side needs a login, a friend only the link ----
  const groups = new Groups(db, commerce), code = (req: Request) => String(req.params.code), friends = limit(120, byIp)
  app.get('/api/group', session, async (_req, res) => { res.json(await groups.mine(me(res))) })
  app.post('/api/group', session, async (_req, res) => { res.json(await groups.open(me(res))) })
  app.delete('/api/group', session, async (_req, res) => { await groups.close(me(res)); res.status(204).end() })
  app.get('/api/group/:code', friends, async (req, res) => { res.json(await groups.look(code(req))) })
  app.post('/api/group/:code/join', friends, async (req, res) => { res.status(201).json(await groups.join(code(req), JoinGroup.parse(req.body))) })
  app.get('/api/group/:code/menu', friends, async (req, res) => { res.json(await groups.menu(code(req), bearer(req))) })
  app.post('/api/group/:code/items', friends, async (req, res) => {
    res.json(await groups.add(code(req), bearer(req), z.object({ dish_id: z.string().max(20), quantity: z.number().int().min(1).max(5).default(1) }).parse(req.body)))
  })

  app.delete('/api/group/:code/items/:item', friends, async (req, res) => { res.json(await groups.remove(code(req), bearer(req), z.coerce.number().int().positive().max(2 ** 31 - 1).parse(req.params.item))) })

  // ---- restaurants and riders: their own accounts and cookie, no way into a customer's ----
  const partners = new Partners(db, commerce), STAFF = 'twiggy_staff', desk = (res: Response) => res.locals.staff as Staff, member = (res: Response) => res.locals.staff as Member
  const staff: RequestHandler = async (req, res, next) => {
    const s = await partners.staffFor(cookie(req, STAFF))
    if (!s) throw new AppError('unauthorized', 'Log in first.', 401)
    res.locals.staff = s
    next()
  }
  const inRestaurant: RequestHandler = (_req, res, next) => { if (!res.locals.staff.restaurant_id) throw new AppError('restaurants_only', 'Only the restaurant can do this.', 403); next() }
  const onOrders: RequestHandler = (_req, res, next) => { if (res.locals.staff.role === 'admin') throw new AppError('riders_only', 'Only restaurants and riders can do this.', 403); next() }
  const enter = async (req: Request, res: Response, s: Login) => {
    res.cookie(STAFF, await partners.issue(s), { httpOnly: true, sameSite: 'strict', secure: req.secure, maxAge: 14 * 86_400_000, path: '/api/partner' }).json({ role: s.role })
  }
  const door = limit(20, byIp)
  app.get('/api/partner/restaurants', limit(120, byIp), async (req, res) => { res.json(await partners.free(z.string().max(60).default('').parse(req.query.q))) })
  app.post('/api/partner/restaurant', door, async (req, res) => enter(req, res.status(201), await partners.registerRestaurant(RegisterRestaurant.parse(req.body))))
  app.post('/api/partner/rider', door, async (req, res) => enter(req, res.status(201), await partners.registerRider(RegisterRider.parse(req.body))))
  app.post('/api/partner/login', door, async (req, res) => { const { email, password } = LogIn.parse(req.body); await enter(req, res, await partners.logIn(email, password)) })
  app.post('/api/partner/google', door, async (req, res) => { const g = await googleUser(req); await enter(req, res, await partners.google(g, GoogleStaff.parse(req.body))) })
  app.post('/api/partner/logout', async (req, res) => { await partners.logOut(cookie(req, STAFF)); res.clearCookie(STAFF, { path: '/api/partner' }).status(204).end() })
  app.get('/api/partner', staff, async (_req, res) => { res.json(res.locals.staff.role === 'admin' ? { admin: await partners.metrics() } : await partners.board(desk(res))) })
  app.put('/api/partner/area', staff, onOrders, async (req, res) => { await partners.move(desk(res), RiderArea.parse(req.body)); res.status(204).end() })
  app.post('/api/partner/orders/:id/rider', staff, onOrders, async (req, res) => { await deliveries.assign(desk(res), id(req), z.object({ rider_id: z.uuid() }).parse(req.body).rider_id); res.status(204).end() })
  const kitchen = new Kitchen(db, commerce)
  app.get('/api/partner/menu', staff, inRestaurant, (_req, res) => { res.json(kitchen.menu(member(res))) })
  app.post('/api/partner/dishes', staff, inRestaurant, async (req, res) => { res.status(201).json(await kitchen.addDish(member(res), NewDish.parse(req.body))) })
  app.delete('/api/partner/dishes/:id', staff, inRestaurant, async (req, res) => { res.json(await kitchen.removeDish(member(res), id(req))) })
  app.put('/api/partner/offer', staff, inRestaurant, async (req, res) => { res.json(await kitchen.setOffer(member(res), NewOffer.parse(req.body))) })
  app.delete('/api/partner/offer', staff, inRestaurant, async (_req, res) => { res.json(await kitchen.clearOffer(member(res))) })
  app.get('/api/partner/reviews', staff, inRestaurant, async (_req, res) => { res.json(await reviews.mine(member(res))) })
  app.post('/api/partner/reviews/:id', staff, inRestaurant, async (req, res) => { await reviews.reply(member(res), id(req), z.object({ reply: z.string().trim().min(1).max(300) }).parse(req.body).reply); res.status(204).end() })
  app.post('/api/partner/orders/:id/take', staff, onOrders, async (req, res) => { await deliveries.take(desk(res), id(req)); res.status(204).end() })
  app.post('/api/partner/orders/:id/release', staff, onOrders, async (req, res) => { await deliveries.release(desk(res), id(req)); res.status(204).end() })
  app.post('/api/partner/orders/:id/position', staff, onOrders, limit(60, (_req, res) => desk(res).id), async (req, res) => {
    await deliveries.seen(desk(res), id(req), z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).parse(req.body)); res.status(204).end()
  })
  // Slow enough that a four-digit code cannot be guessed, also because five wrong tries replace it
  const guesses = limit(10, (_req, res) => desk(res).id), codeIn = (req: Request) => z.object({ code: z.string().trim().max(10) }).parse(req.body).code
  app.post('/api/partner/orders/:id/pickup', staff, onOrders, guesses, async (req, res) => { await deliveries.pickUp(desk(res), id(req), codeIn(req)); res.status(204).end() })
  app.post('/api/partner/orders/:id/deliver', staff, onOrders, guesses, async (req, res) => { await deliveries.deliver(desk(res), id(req), codeIn(req)); res.status(204).end() })

  // ---- Genie: one JSON event per line, as they happen ----
  app.get('/api/chat', session, async (_req, res) => { res.json({ ready: !!genie.model, messages: await genie.history(me(res)) }) })
  app.delete('/api/chat', session, async (_req, res) => { await genie.clear(me(res)); res.status(204).end() })
  app.post('/api/chat', session, limit(20, (_req, res) => me(res).id), limit(60, byIp), async (req, res) => {
    const { message, here } = z.object({ message: z.string().trim().min(1).max(1000), here: NewPlace.omit({ label: true }).required().optional() }).parse(req.body), user = me(res)
    if (here) point(here.city, here.lat, here.lng)
    genie.begin(user)
    res.set({ 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' }).flushHeaders()
    // If the browser goes away the turn still finishes, so an order is never left half recorded
    await genie.reply(user, message, `http://127.0.0.1:${req.socket.localPort}/mcp`, e => { if (!res.destroyed) res.write(JSON.stringify(e) + '\n') }, here)
    res.end()
  })

  // ---- MCP: stateless, so any instance can answer any request ----
  const mcpUser: RequestHandler = async (req, res, next) => {
    const user = await auth.userFor(bearer(req), ['mcp']) // header only: a browser cookie never reaches the tools
    if (!user) {
      res.status(401).set('WWW-Authenticate', `Bearer realm="twiggy", resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`).json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Send a valid Twiggy token: Authorization: Bearer <token>. The README explains how to get one.' } })
      return
    }
    res.locals.user = user
    next()
  }
  app.post('/mcp', mcpUser, limit(600, (_req, res) => me(res).id), async (req, res) => {
    const server = createMcpServer(commerce, me(res))
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.on('close', () => { void transport.close(); void server.close() })
    await server.connect(transport as any)
    await transport.handleRequest(req, res, req.body)
  })
  app.all('/mcp', mcpUser, (_req, res) => { res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'This server is stateless: use POST.' } }) })

  app.use('/api', () => { throw new AppError('not_found', 'There is nothing at this address.', 404) })
  app.use((e: any, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(e)
    if (e instanceof AppError) return void res.status(e.status).json({ error: { code: e.code, message: e.message } })
    if (e instanceof z.ZodError) return void res.status(400).json({ error: { code: 'invalid_input', message: e.issues.map(i => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ') } })
    if (e?.expose && e.status) return void res.status(e.status).json({ error: { code: 'bad_request', message: 'The request could not be read. Send valid JSON.' } })
    console.error(e)
    res.status(500).json({ error: { code: 'internal_error', message: 'Something went wrong on our side. Try again.' } })
  })
  return app
}

/** A simple per-minute limit, held in memory. Enough for one instance. */
function limit(perMinute: number, key: (req: Request, res: Response) => string): RequestHandler {
  let hits = new Map<string, number>(), windowEnds = 0
  return (req, res, next) => {
    const now = Date.now()
    if (now > windowEnds) { hits = new Map(); windowEnds = now + 60_000 }
    const k = key(req, res), n = (hits.get(k) ?? 0) + 1
    hits.set(k, n)
    if (n > perMinute) {
      res.set('Retry-After', String(Math.ceil((windowEnds - now) / 1000)))
      throw new AppError('too_many_requests', 'Too many requests. Wait a minute and try again.', 429)
    }
    next()
  }
}
