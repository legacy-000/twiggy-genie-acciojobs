import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { LanguageModel } from 'ai'
import type { Google } from '../src/google.ts'
import { createApp } from '../src/app.ts'
import { Catalog } from '../src/catalog.ts'
import { Commerce } from '../src/commerce.ts'
import { openDb } from '../src/db.ts'
import pg from 'pg'

/** A full server on a random port. Set TEST_DATABASE_URL to run against real Postgres instead of the embedded one. */
export async function startServer(model?: LanguageModel, google?: Google) {
  const db = await openDb(await ownSpace(process.env.TEST_DATABASE_URL))
  const clock = { skew: 0 }
  const commerce = new Commerce(db, await Catalog.load(db), 10, () => new Date(Date.now() + clock.skew))
  // The port comes first, because the app has to know its own address for logins
  const http = createServer().listen(0, '127.0.0.1')
  await new Promise(ok => http.once('listening', ok))
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`
  http.on('request', createApp(db, commerce, model, url, google))
  const clients: Client[] = []

  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })

  async function token(profile: Record<string, unknown> = {}) {
    const res = await post('/api/eval/token', { diet: 'veg', allergens: [], city: 'Bengaluru', ...profile })
    if (!res.ok) throw new Error(await res.text())
    return ((await res.json()) as { token: string }).token
  }

  /** An MCP client signed in as a fresh user. call() returns data, or { error } when the tool refuses. */
  async function shopper(profile?: Record<string, unknown>) {
    const bearer = await token(profile)
    const client = new Client({ name: 'test', version: '1' })
    await client.connect(new StreamableHTTPClientTransport(new URL(url + '/mcp'), { requestInit: { headers: { Authorization: `Bearer ${bearer}` } } }) as any)
    clients.push(client)
    const call = async (name: string, args: Record<string, unknown> = {}): Promise<any> => {
      const r: any = await client.callTool({ name, arguments: args })
      if (!r.isError) return r.structuredContent
      try { return JSON.parse(r.content[0].text) } catch { return { error: { code: 'rejected_by_schema', message: r.content[0].text } } }
    }
    return { call, client, bearer }
  }

  return {
    url, db, commerce, post, token, shopper,
    /** Moves the server's clock forward. */
    skip: (minutes: number) => { clock.skew += minutes * 60_000 },
    async stop() { await Promise.all(clients.map(c => c.close())); http.closeAllConnections(); http.close(); await db.close() },
  }
}
export type Server = Awaited<ReturnType<typeof startServer>>

/** Every test server gets an empty schema of its own, or test files on a shared Postgres would see each other's orders. */
async function ownSpace(url?: string) {
  if (!url) return
  const name = `t_${randomBytes(6).toString('hex')}`, c = new pg.Client({ connectionString: url }), mine = new URL(url)
  await c.connect()
  await c.query(`CREATE SCHEMA ${name}`)
  await c.end()
  mine.searchParams.set('options', `-c search_path=${name}`)
  return mine.href
}
