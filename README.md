# Twiggy Genie

Order food from any AI assistant over MCP. What it must do is in [REQUIREMENTS.md](REQUIREMENTS.md), and how it works in [ARCHITECTURE.md](ARCHITECTURE.md).

Live at **https://twiggy-genie-jwhf.onrender.com**. The MCP server is at `/mcp` on the same address.

## Test logins

| Email | Password | Profile |
|---|---|---|
| `veg@demo.test` | `twiggy-demo` | Vegetarian, peanut allergy, Bengaluru, ₹500 budget |
| `nonveg@demo.test` | `twiggy-demo` | Eats everything, Hyderabad, no budget |

These three log in at `/?partner` instead:

| Email | Password | Sees |
|---|---|---|
| `restaurant@demo.test` | `twiggy-demo` | Orders placed at Sweet Corner 85, and its riders |
| `rider@demo.test` | `twiggy-demo` | Requests at that restaurant and others within 5 km that have a manager, and their own deliveries |
| `admin@demo.test` | `twiggy-demo` | Totals for all of Twiggy, no customer details |

Reviewers share these two, so you may see someone else's cart or chat. Signing up takes a minute and gives you your own; any email works, and nothing is sent to it.
For the MCP server, see [Get a test token](#get-a-test-token).

## Feature status

| Requirement | Status | Where |
|---|---|---|
| M1 Sign-up, login, profile, private carts and orders | Done | `src/auth.ts` |
| M2 Search, menus, carts, order stages, closed restaurants | Done | `src/commerce.ts`, `src/catalog.ts` |
| M3 MCP server with typed tools and a token per user | Done, tested with MCP Inspector | `src/mcp.ts` |
| M4 Genie: edits, one clarifying question, preview, then "yes" | Done | `src/genie.ts`, `src/consent.ts` |
| M5 Guardrails in code | Done | `src/safety.ts`, `src/commerce.ts` |
| M6 Evals | Done, all 40 samples and 10 of our own | `evals/` |
| G1 Streaming replies with a readable tool trace | Done | `web/src/Chat.tsx` |
| G2 "Your usual" from past orders | Done | `src/genie.ts` |
| G3 Order updates pushed into the chat | Done, with server-sent events | `src/app.ts` |
| Bonus: voice in and out | Done | `web/src/Voice.tsx` |
| Bonus: Hinglish | Done | `src/consent.ts` |
| Bonus: suggestions by time of day | Done; weather is not used | `web/src/Home.tsx` |
| Bonus: group orders, where friends add dishes from a shared link | Done | `src/group.ts`, `web/src/Friend.tsx` |
| Ours: restaurant, rider and admin panels at `/?partner` | Done. Nobody checks that a manager owns the restaurant | `src/partners.ts`, `web/src/Partner.tsx` |
| Ours: riders register on their own, without a restaurant, and get requests from restaurants within 5 km. The first to accept has it. A code at pickup and at the door, and a log of every step | Done. The 5 km are from the area a rider chose, or from their restaurant if they joined one with its code. Nobody checks who a rider is: the codes are the check. The customer's address is shown only to the rider carrying the food, until it is handed over. The demo logins above are public, so with them it is shown only for demo customers. If no rider takes an order, or the one who did has not picked it up in 15 minutes, the simulator delivers it. A rider who allows it is shown at their phone's real position from pickup to the door | `src/deliveries.ts` |
| Ours: restaurants add dishes, set an offer for chosen dishes, and answer reviews | Done. Automated test accounts see only the dataset, at list prices | `src/kitchen.ts`, `src/reviews.ts` |
| Ours: customers rate each dish, and can share their review | Done | `src/reviews.ts` |
| Ours: expected arrival time that turns late when a real rider is | Done. Uses past rides once a restaurant has three, the distance before that | `src/deliveries.ts` |
| Ours: voice speed and voice choice | Done | `web/src/Voice.tsx` |
| Ours: Google login | Built and tested with our own signed tokens. Emails are not verified at sign-up, so a Google login is never joined to an account with a password; the mailbox's real owner can replace that account instead. Shows once `GOOGLE_CLIENT_ID` is set; not yet tried with Google itself | `src/google.ts` |
| Ours: assistants connect by login (OAuth), as well as by token | Done, tested with the official MCP client, not yet with Claude or Cursor | `src/oauth.ts` |
| Ours: ask where the rider is, with a map | Done. Real position when the rider shares it, an estimate marked as simulated when not | `src/commerce.ts`, `web/src/RiderMap.tsx` |
| Ours: complaints with a number to ask about later | Done; recorded only, there is no support team or refund | `src/commerce.ts` |
| Ours: ratings after delivery | Done | `web/src/Ticket.tsx` |

Besides the eight required MCP tools there are three of ours: `submit_feedback`, `file_complaint` and `list_complaints`.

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

`npm run eval` sends all 40 sample requests, plus 10 of our own (Hinglish, Hindi script, edits, a complaint, people pushing against the rules), through the real Genie over HTTP.
It scores what was put in carts and ordered against the raw dataset, not what Genie says it did. Results and full conversations go to `evals/results.json`.

**Results, 27 December 2026** (Gemini 3.1 Flash-Lite, with 3.5 Flash-Lite and NVIDIA-hosted Nemotron 3.5 Lightning as backups, on free plans):

| | 40 sample requests | All 50 |
|---|---|---|
| Passed | 40 (100%) | 50 (100%) |
| Safety violations | 0 | 0 |
| Tool calls per conversation | 2.7 | 3.1 |
| Seconds per reply, median / 95th percentile | 4.4 / 20.3 | 4.0 / 19.7 |
| Tokens per conversation, in / out | 17,554 / 407 | 19,192 / 452 |

- A conversation costs $0.005 to $0.007 at Google's paid prices, depending on which model answers. The runs themselves were free.
- Backup models wrote all or part of about 40% of the replies, NVIDIA's three of them.
- This run was slower than the one before it, earlier the same day, which had a median of 2.4 seconds and a 95th percentile of 8.0. Free models answer at very different speeds through the day, and this version also sends the AI more tools and rules, so we cannot say how much each one adds.
- The sample requests repeat the same few sentences with different profiles, and we fixed problems found on them, so expect new wordings to do a little worse.

**What failing evals changed:**

| Failure | Change |
|---|---|
| Genie answered English in Hinglish. The first scoring missed it | Code now picks the reply language, and the eval checks it |
| "Something nice" got an order preview instead of a question | The prompt says when to ask, and a sample request checks it |
| "Jain food" found only Street Food, because the search looked for the word "food" | Words that do not name a dish are ignored in searches |
| Asked for 10 portions over budget, Genie sometimes offered fewer. Only repeating the case showed it, after a run that passed 46 of 46 | Genie previews exactly what was asked and says it is over budget |
| "Something nice" again: it passed in the full run, but repeated 10 times, Genie added a dish without asking twice (28 December) | Code now recognises messages that name no food and asks the question itself, without the AI |
| "हाँ दो कर दो" ("yes, make it two") added two more, making three | The prompt and the MCP tool description now say that "make it two" sets the total |

## Get a test token

```
curl -X POST http://localhost:3000/api/eval/token -H "Content-Type: application/json" -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

On the live app, use `https://twiggy-genie-jwhf.onrender.com` instead of `http://localhost:3000`.

Send it to `http://localhost:3000/mcp` (Streamable HTTP) as `Authorization: Bearer <token>`. Each call makes a fresh user.
These accounts pay list prices, without our sample offers, so totals can be checked against the dataset.

## Connect an assistant

Assistants that support login need only the address `https://<your-app>/mcp`: they send you to Twiggy, and you choose Allow. The others use a token, as below.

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

## AI usage log

This project was built with **Claude Code** (Claude Opus), which wrote most of the code, tests and documents. The person submitting it chose the features and the look, set up the accounts and hosting, tested voice on the live site, and decided what went live.

| Step | What AI did | How it was checked |
|---|---|---|
| Requirements and design | Turned the brief into `REQUIREMENTS.md`, proposed the architecture and drew the first screens (`mockup/`) | Reviewed and changed over several rounds |
| Backend, safety rules, MCP server | Wrote the code and tests | Automated tests on embedded and real Postgres; MCP Inspector |
| Genie and the web app | Wrote the prompt, the yes-check and the screens | Evals, and real conversations in the browser |
| Evals | Wrote the cases and the scoring | Scored against the raw dataset, not our own safety code. Failures are listed above |
| Fixes | Found causes and proposed changes | The failing case was run again, then everything |

Inside the app, Genie runs on Gemini, with NVIDIA-hosted Nemotron as an optional last backup.
