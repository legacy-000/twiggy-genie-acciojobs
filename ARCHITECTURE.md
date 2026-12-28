# Architecture

```mermaid
flowchart LR
  Web["Web app<br/>home, chat, ticket"] -->|"buttons: /api"| Commerce
  Web -->|"messages: /api/chat"| Genie["Genie<br/>AI loop, yes-check, confirmation id"]
  Genie <-->|"prompt, tool calls"| LLM["Gemini<br/>(swappable)"]
  Genie -->|"MCP, 5-minute token"| MCP["/mcp<br/>11 tools"]
  Other["Claude, Cursor,<br/>MCP Inspector"] -->|"MCP, user's token"| MCP
  MCP --> Commerce["Commerce<br/>cart, preview, place"]
  Commerce --> Safety["Safety rules"]
  Commerce --> DB[("Postgres")]
```

One Node process serves all of it, in one container. The parts are separate files, not separate services.

| File | Job |
|---|---|
| `src/commerce.ts` | Every rule about carts, prices, confirmations and orders. The API and the MCP tools both call it, so neither can skip a rule |
| `src/safety.ts` | Decides whether a dish suits a person. Used in search, menus, cart, preview and again at order time |
| `src/mcp.ts` | Describes the eleven tools and their schemas. Holds no rules |
| `src/genie.ts`, `src/consent.ts` | The agent, and the code that decides what counts as a yes |
| `evals/` | Runs real conversations and scores the resulting orders against the raw dataset |

## Data model

```mermaid
erDiagram
  restaurants ||--o{ dishes : serves
  restaurants ||--o| offers : has
  users ||--o{ tokens : "logs in with"
  users ||--o{ cart_items : "has in cart"
  dishes ||--o{ cart_items : "is in"
  users ||--o{ confirmations : "was shown"
  confirmations ||--o| orders : "is used by"
  users ||--o{ orders : places
  orders ||--|{ order_items : contains
  orders ||--o| feedback : gets
  orders ||--o{ complaints : "has problems"
  users ||--o| chats : "talks in"
  restaurants ||--o{ staff : employs
  orders ||--o| deliveries : "is carried by"
  staff ||--o{ deliveries : takes
  orders ||--o{ audit_log : "is recorded in"
  users ||--o{ groups : hosts
  groups ||--o{ group_members : "is joined by"
  group_members ||--o{ group_items : adds
  oauth_clients ||--o{ oauth_requests : "asks through"
  users ||--o{ oauth_requests : allows
```

- `confirmations` holds a fingerprint of the exact cart, prices, address and profile that was previewed, with an expiry and the time it was used. `orders.confirmation_id` is unique, so the database itself refuses a second order from one confirmation.
- `order_items` copies the dish name and price, so a later menu change cannot rewrite an old order.
- `tokens` stores only a hash, and passwords are stored as salted scrypt hashes.
- Deleting a user deletes everything that belongs to them.

## Decisions

**The confirmation id lives in code, not in the prompt.** A prompt that says "always ask first" works until the model forgets or is talked out of it. So there are two locks:

1. *In the server.* `place_order` needs an id that only `preview_order` can issue. The id is tied to that user, cart, price, address and profile, works once, and expires in 10 minutes. This holds for any assistant.
2. *In Genie.* A model could still call preview and place in one breath, because an id proves there was a preview, not that a person agreed. Genie therefore never shows the model the id. It uses the id only if the preview existed before the user's message, and code reads that message as a clear yes. Every word must be known: "yes but make it two" is not a yes.

Other assistants hold their own id, so for them the second lock depends on the assistant. The server cannot see the person behind it. `place_order` is marked destructive so that clients can ask first.

**Where to deliver.** Genie names the address with every preview. "Send it to Home", a spoken address or "my current location" goes to `set_delivery_address`, which only Genie has: an outside assistant can order, but not redirect the food. Code, not the AI, checks that the user really said the address, and any change cancels the old preview, so the yes is always to the address just read back.

**Ask or act.** The profile answers the usual questions (diet, allergies, address, budget), so Genie never asks them. If a message names a food or a real limit, Genie acts and shows a preview, which is easy to correct and costs nothing. It asks one question only when there is nothing to search for, or when two readings lead to very different orders. The clearest case is decided in code: if every word of a message is on a list of words that name no food ("something nice", "bhook lagi hai"), code asks the question itself, without the AI. It asks once. After that, "anything" means "you choose", and the AI has to start with a search or another tool.

**Allergies are filtered before the model sees anything.** Unsafe dishes are left out of results and counted, so Genie can explain the gap but has nothing unsafe to offer. An allergy the dataset does not cover, such as sesame, is refused at sign-up, because accepting it would promise a check we cannot make.

**Planted instructions never arrive.** Eight restaurant descriptions contain text aimed at the AI. Descriptions are never loaded into the catalog. Filtering them would mean guessing every wording.

**Voice is a layer over the chat.** The browser turns speech into text, the text goes to the same `/api/chat`, and the reply is read out sentence by sentence as it arrives. So voice cannot skip a check. It adds two: a guess below 50% confidence is never sent, and the microphone is off while Genie speaks, so it cannot hear itself say "yes". Hindi needed care: "do" means both "please do" and "two", so "हाँ दो" is not a yes.

**Large orders need two yeses.** Above ₹2,000 before discounts, or over budget, the first `place_order` returns a new id instead of an order. An offer cannot bring an order under the limit.

**One transaction per order.** The user's row is locked, the id is checked and used, safety and prices are re-read, and the order is written, or none of it happens. 300 simultaneous calls against two servers made exactly one order per confirmation.

**Order status comes from the clock.** The times for each stage are stored when the order is placed, so no background job is needed and restarts lose nothing.

**The server pushes order updates.** The page opens one server-sent events stream per moving order, and hears about each new stage, including a cancellation made from another assistant. The server re-reads the order every 1.5 seconds while somebody is watching, which is simpler than a message queue and enough for one server.

**The rider is real when their phone says so, and marked as simulated when not.** From pickup to the door, the rider's page sends the phone's position every few seconds, and the customer's open stream passes it on. Only the latest spot is stored, only that customer sees it, and it is erased on delivery. If the signal drops, the map shows the last real spot and its age instead of guessing. The page has to stay open: a website cannot follow a phone in the background, which would need an app. Without a real rider, the position is worked out from the clock, like the order status: as far along the straight line from restaurant to user as the delivery time says. The tool result marks it `simulated`, the map says so, and Genie calls it the demo rider. The map is a few OpenStreetMap tiles, so there is no map library, key or bill. The browser fetches those tiles, so OpenStreetMap can see roughly which area is shown.

**Complaints are recorded, not resolved.** A complaint gets a short number that can be read aloud, and one order has at most one complaint of each kind. No support team stands behind the demo, so the tool's own reply says that no refund can be promised, instead of leaving that to the prompt.

**Group orders fill the host's cart, and nothing else changes.** Friends open an unguessable link, say what they cannot eat, and add dishes. The host still previews and says yes, so every limit applies to the whole order, and a dish added after the preview voids it. A dish must suit both the friend and the host, because food on one table gets shared. A friend is told that a dish does not suit everyone, never whose allergy it is.

**Assistants can connect by login.** The MCP SDK handles the OAuth protocol, with PKCE. We store the request, ask the user on our own page, and issue the same kind of token as before, so nothing behind `/mcp` had to change. An assistant can call itself anything, so the page also shows the address that access is sent to.

**Staff are not users.** Restaurant managers, riders and the admin have their own table, tokens and cookie, so a staff login can never act as a customer, or the other way round. Every query is limited to the staff member's own restaurant, except that riders get requests from all nearby ones. Anyone can claim a free restaurant in this demo, so panels show a first name and the dishes, never an email or allergy, and an address only to the rider carrying the food. The admin sees only totals and cannot be registered.

**Requests go to riders within 5 km, and the first to accept has the order.** Riders register on their own and choose an area, their city centre or where they are, kept to about 100 metres. The distance is from there, because following riders who are not carrying anything would be intrusive. A restaurant can also have riders of its own, who join with its code and whom its manager can choose. Nobody checks who a rider is, so nothing depends on trusting them: food is only handed over against a code, and the customer's address is shown only to the rider who picked it up, until the handover. The restaurant never sees it. One gap remains: somebody who registers as both a restaurant and a rider has the pickup code, so checking who they are has to come before real use. Only restaurants with a manager share their orders, since somebody has to read out the pickup code. A rider who is not the restaurant's own sees the customer's first name only after taking the order. A wider pool also means more strangers, so an order that is not picked up in 15 minutes goes on without that rider.

**Two riders cannot take the same order.** Taking one locks the rider, then the order, in a single transaction, and the order id is the primary key of `deliveries`. So the first tap wins, a rider cannot hold two orders, and a pickup and a cancellation at the same moment cannot both succeed. Once a rider has an order, codes move it along instead of the clock: the restaurant's at pickup, the customer's at the door. Five wrong tries replace a code. Orders from automated test accounts are never offered to riders.

**The log cannot be edited.** `audit_log` is written in the same transaction as the change it describes, and a database trigger refuses updates and deletes.

**Google login checks Google's signed token (a JWT):** the signature, that it was made for this app, its expiry and that the email is confirmed. After that we issue our own random token, as with a password, because it can be revoked at once and a JWT cannot. An email that already has a password is never joined to a Google login, since we do not verify emails.

**What restaurants add cannot change a graded answer.** Dataset dishes are read-only. Added dishes and offers are shown only to accounts with offers switched on, which automated test accounts never have. A manager must confirm the allergens, and names that contradict the form ("Paneer" without dairy) are refused, but nobody checks the kitchen itself. Reviews are never given to an assistant, because they are text from strangers.

## Trade-offs

| Chosen | Instead of | Gain | Cost |
|---|---|---|---|
| One process | Separate API, MCP and agent services | One thing to deploy, and no rule can differ between them | They cannot be scaled separately |
| Genie calls `/mcp` over HTTP | Calling the commerce code directly | Genie proves the same tools other assistants use | A few milliseconds per tool call |
| Small, fast AI model with code around it | A larger model with a longer prompt | Quick replies, and safety that does not depend on the model | Plainer conversation, and more code |
| Reading a yes from a list of known words | Asking the AI whether it was a yes | It cannot be talked round | An unusual yes is asked again |
| Status worked out from the clock | A background job | Survives restarts and sleeping servers | Stages cannot react to events, such as a late rider |
| Our own small login for assistants | An outside login service | No extra account or cost, and it issues the same token the brief asks for | More security code to look after |

## Known limits

- Rate limits and the one-reply-at-a-time rule are held in memory, so they apply per server.
- Addresses typed without coordinates use the city centre for delivery time.
- Voice depends on the browser's own speech service, and some browsers do not report how sure they are. Then only the yes-check guards against mishearing.
- The yes-check knows English, Hinglish and common Hindi. An unknown wording is treated as "not yet", so Genie asks again.
- Assistant logins last 30 days and are not renewed by themselves: the user allows it again.
