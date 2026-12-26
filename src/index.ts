import { createApp } from './app.ts'
import { Catalog } from './catalog.ts'
import { Commerce } from './commerce.ts'
import { openDb } from './db.ts'
import { modelFromEnv } from './genie.ts'

try { process.loadEnvFile() } catch { /* no .env file: defaults are fine */ }

const url = process.env.DATABASE_URL || undefined
if (!url && process.env.NODE_ENV === 'production') throw new Error('Set DATABASE_URL in production, or orders are lost on restart.')
const db = await openDb(url, '.data/db')
const commerce = new Commerce(db, await Catalog.load(db), Number(process.env.SIM_SPEED) || 10)
const model = modelFromEnv()
if (!model) console.log('No GEMINI_API_KEY: Genie chat is off, everything else works.')
const port = Number(process.env.PORT) || 3000
const server = createApp(db, commerce, model).listen(port, () => console.log(`Twiggy is running on port ${port}. MCP endpoint: /mcp`))

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => server.close(() => void db.close().then(() => process.exit(0))))
