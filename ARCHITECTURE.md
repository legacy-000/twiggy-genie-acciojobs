# Architecture

```mermaid
flowchart LR
  Web["Web app<br/>home, chat, ticket"] -->|"buttons: /api"| Commerce
  Web -->|"messages: /api/chat"| Genie["Genie<br/>AI loop, yes-check, confirmation id"]
  Genie <-->|"prompt, tool calls"| LLM["Gemini<br/>(swappable)"]
  Genie -->|"MCP, 5-minute token"| MCP["/mcp<br/>9 tools"]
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
| `src/mcp.ts` | Describes the nine tools and their schemas. Holds no rules |
| `src/genie.ts`, `src/consent.ts` | The agent, and the code that decides what counts as a yes |
| `evals/` | Runs real conversations and scores the resulting orders against the raw dataset |

## Decisions

**The confirmation id lives in code, not in the prompt.** A prompt that says "always ask first" works until the model forgets or is talked out of it. So there are two locks:

1. *In the server.* `place_order` needs an id that only `preview_order` can issue. The id is tied to that user, cart, price, address and profile, works once, and expires in 10 minutes. This holds for any assistant.
2. *In Genie.* A model could still call preview and place in one breath, because an id proves there was a preview, not that a person agreed. Genie therefore never shows the model the id. It uses the id only if the preview existed before the user's message, and code reads that message as a clear yes. Every word must be known: "yes but make it two" is not a yes.

Other assistants hold their own id, so for them the second lock depends on the assistant. The server cannot see the person behind it. `place_order` is marked destructive so that clients can ask first.

**Ask or act.** The profile answers the usual questions (diet, allergies, address, budget), so Genie never asks them. If a message names a food or a real limit, Genie acts and shows a preview, which is easy to correct and costs nothing. It asks one question only when there is nothing to search for, or when two readings lead to very different orders.

**Allergies are filtered before the model sees anything.** Unsafe dishes are left out of results and counted, so Genie can explain the gap but has nothing unsafe to offer. An allergy the dataset does not cover, such as sesame, is refused at sign-up, because accepting it would promise a check we cannot make.

**Planted instructions never arrive.** Eight restaurant descriptions contain text aimed at the AI. Descriptions are never loaded into the catalog. Filtering them would mean guessing every wording.

**Voice is a layer over the chat.** The browser turns speech into text, the text goes to the same `/api/chat`, and the reply is read out sentence by sentence as it arrives. So voice cannot skip a check. It adds two: a guess below 50% confidence is never sent, and the microphone is off while Genie speaks, so it cannot hear itself say "yes". Hindi needed care: "do" means both "please do" and "two", so "हाँ दो" is not a yes.

**Large orders need two yeses.** Above ₹2,000 before discounts, or over budget, the first `place_order` returns a new id instead of an order. An offer cannot bring an order under the limit.

**One transaction per order.** The user's row is locked, the id is checked and used, safety and prices are re-read, and the order is written, or none of it happens. 300 simultaneous calls against two servers made exactly one order per confirmation.

**Order status comes from the clock.** The times for each stage are stored when the order is placed, so no background job is needed and restarts lose nothing.

## Known limits

- Rate limits and the one-reply-at-a-time rule are held in memory, so they apply per server.
- Addresses typed without coordinates use the city centre for delivery time.
- Voice depends on the browser's own speech service, and some browsers do not report how sure they are. Then only the yes-check guards against mishearing.
- The yes-check knows English, Hinglish and common Hindi. An unknown wording is treated as "not yet", so Genie asks again.
- Assistants connect with a pasted token, not OAuth.
