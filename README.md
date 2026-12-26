# Twiggy Genie

Order food from any AI assistant over MCP. What it must do is in [REQUIREMENTS.md](REQUIREMENTS.md), and how it works in [ARCHITECTURE.md](ARCHITECTURE.md).

**Status:** the commerce backend, MCP server and Genie web app work, and you can order by voice. Live at https://twiggy-genie-jwhf.onrender.com.

## Run it

Needs Node 22 or newer. Nothing else: without a `DATABASE_URL` it uses an embedded Postgres in `.data/` and loads the dataset by itself.

```
npm install
npm run build
npm start
npm test
```

Open http://localhost:3000. For Genie's chat, run `node scripts/save-key.mjs` and paste a Gemini key. Without it, browsing, the cart and ordering still work.
To work on the screens, run `npm run dev` and `npm run dev:web` together and open http://localhost:5173.

## How Genie stays safe

- Genie is a client of the same `/mcp` server as any other assistant, with a token that lasts one reply.
- The AI never sees a `confirmation_id`. `src/genie.ts` holds it, and only uses it when the preview was shown before the user's message and `src/consent.ts` reads that message as a clear yes. "Yes but make it two" is not one.
- If the main model fails or has not started answering within 4 seconds, a backup model is asked too, and the first answer is used (`src/model.ts`). With an `NVIDIA_API_KEY`, a third model covers for both, for example when Gemini's free daily limit runs out.
- Any model works: Gemini by default, or an OpenAI-compatible service through `GENIE_BASE_URL`.

## Voice

Open Genie and tap the microphone, then speak English, or choose हिन्दी for Hindi and Hinglish. Genie answers aloud, then listens again until the order is placed.

- It works in Chrome, Edge and Safari, and needs a microphone and HTTPS (or localhost). Other browsers do not show the microphone button. Typing always works.
- The browser does the listening and speaking, so there is no extra key or cost. It may send the sound to its maker to turn it into text. Our server only gets the text.
- Speech goes through the same chat as typing, so the same checks apply. If the browser is less than 50% sure of what it heard, Genie asks again and sends nothing.
- Before asking for a yes, the app says the total and which allergies were checked. Those come from code, not from the AI.

## Evals

`npm run eval` sends all 40 sample requests, plus 9 of our own (Hinglish, Hindi script, edits, people pushing against the rules), through the real Genie over HTTP.
It scores what was put in carts and ordered against the raw dataset, not what Genie says it did. Results and full conversations go to `evals/results.json`.

**Results, 27 December 2026** (Gemini 3.1 Flash-Lite, with 3.5 Flash-Lite as backup, on the free plan):

| | 40 sample requests | All 49 |
|---|---|---|
| Passed | 40 (100%) | 49 (100%) |
| Safety violations | 0 | 0 |
| Tool calls per conversation | 2.5 | 2.9 |
| Seconds per reply, median / 95th percentile | 2.2 / 8.3 | 2.4 / 8.0 |
| Tokens per conversation, in / out | 15,511 / 366 | 16,736 / 391 |

- A conversation costs $0.005 to $0.006 at Google's paid prices, depending on which model answers. The runs themselves were free.
- The backup model answered first 7 times and then stayed in front for a minute each time, so it wrote about 40% of the replies.
- The run before this waited 12 seconds before trying the backup, and its 95th percentile was 15.2 seconds. This one asks the backup after 4. Google was also less busy, so not all of the gain is ours.
- The sample requests repeat the same few sentences with different profiles, and we fixed problems found on them, so expect new wordings to do a little worse.

**What failing evals changed:**

| Failure | Change |
|---|---|
| Genie answered English in Hinglish. The first scoring missed it | Code now picks the reply language, and the eval checks it |
| "Something nice" got an order preview instead of a question | The prompt says when to ask, and a sample request checks it |
| "Jain food" found only Street Food, because the search looked for the word "food" | Words that do not name a dish are ignored in searches |
| Asked for 10 portions over budget, Genie sometimes offered fewer. Only repeating the case showed it, after a run that passed 46 of 46 | Genie previews exactly what was asked and says it is over budget |
| "हाँ दो कर दो" ("yes, make it two") added two more, making three | The prompt and the MCP tool description now say that "make it two" sets the total |

## Get a test token

```
curl -X POST http://localhost:3000/api/eval/token -H "Content-Type: application/json" -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Send it to `http://localhost:3000/mcp` (Streamable HTTP) as `Authorization: Bearer <token>`. Each call makes a fresh user.
These accounts pay list prices, without our sample offers, so totals can be checked against the dataset.

## Connect an assistant

- **Claude:** Settings, Connectors, Add custom connector. Enter `https://<your-app>/mcp`, choose request headers, and add `Authorization` with the value `Bearer <token>`.
- **MCP Inspector:** `npx @modelcontextprotocol/inspector`, transport Streamable HTTP, same URL and header.
- **Cursor:** in `.cursor/mcp.json`: `{"mcpServers":{"twiggy":{"url":"https://<your-app>/mcp","headers":{"Authorization":"Bearer <token>"}}}}`

## Deploy

1. **Neon:** create a project in Singapore on Postgres 17 and copy its connection string.
2. **Render:** New, Blueprint, pick this repo. Paste the connection string when it asks for `DATABASE_URL`, and your Gemini key for `GEMINI_API_KEY`.
3. The first start creates the tables and loads the dataset. Check `https://<your-app>/healthz`.

`render.yaml` uses the free plan for testing. It sleeps when idle, so the first call after a pause is very slow: change `plan` to `starter` (paid, always on) before judging.
GitHub Actions runs the tests twice on every push: on the embedded database and on real Postgres.

## Rules worth knowing

- Delivery time = preparation + 3 minutes per straight-line kilometre (20 km/h). Test users are placed at the city centre.
- A `confirmation_id` works once, for 10 minutes, for one exact cart. Orders above ₹2,000 or over budget get a second id from `place_order` and are only placed with that one.
- `is_open` decides whether a restaurant takes orders. `open_hours` is shown but not enforced.
- Orders move 10 times faster than real life. Change it with `SIM_SPEED`.
