import { createApp } from './app.ts'
import { Auth } from './auth.ts'
import { Catalog } from './catalog.ts'
import { Commerce } from './commerce.ts'
import { openDb } from './db.ts'
import { Google } from './google.ts'
import { modelFromEnv } from './model.ts'
import { Partners } from './partners.ts'

try { process.loadEnvFile() } catch { /* no .env file: defaults are fine */ }

const url = process.env.DATABASE_URL || undefined
if (!url && process.env.NODE_ENV === 'production') throw new Error('Set DATABASE_URL in production, or orders are lost on restart.')
const db = await openDb(url, '.data/db')
await new Auth(db).seedDemo()
const commerce = new Commerce(db, await Catalog.load(db), Number(process.env.SIM_SPEED) || 10)
const partners = new Partners(db, commerce)
await partners.seedDemo()
await partners.seedAdmin()
const model = modelFromEnv()
if (!model) console.log('No GEMINI_API_KEY: Genie chat is off, everything else works.')
const port = Number(process.env.PORT) || 3000
const server = createApp(db, commerce, model, process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${port}`, process.env.GOOGLE_CLIENT_ID ? new Google(process.env.GOOGLE_CLIENT_ID) : undefined).listen(port, () => console.log(`Twiggy is running on port ${port}. MCP endpoint: /mcp`))

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  server.close(() => void db.close().then(() => process.exit(0)))
  setTimeout(() => server.closeAllConnections(), 8000).unref() // replies get time to finish; live order updates would never end by themselves
})
