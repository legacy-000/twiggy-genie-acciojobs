# Twiggy Genie: requirements

Order food from any AI assistant over MCP, or from Twiggy's own web agent, Genie.
Three pieces: a commerce backend, a remote MCP server at `/mcp`, and the Genie web app. Genie is just another MCP client.

Tags: **[M]** the brief requires it, **[G]** the brief calls it good to have, **[B]** bonus, **[+]** our own addition.

## Functional requirements

### Accounts and profile
- **FR1 [M]** Sign up, log in and log out.
- **FR2 [M]** Profile: address and city, diet (veg, eggetarian, nonveg, jain), allergens, default budget.
- **FR3 [M]** Every cart, preview and order belongs to one user. Nobody can read or change another user's.
- **FR4 [M]** `POST /api/eval/token` with `{diet, allergens, city, budget}` creates a fresh user and returns `{"token"}`, usable at `/mcp`.

### Restaurants, cart and orders
- **FR5 [M]** Search by cuisine, veg, price, rating and delivery time. Delivery time = preparation + distance-based travel.
- **FR6 [M]** Menus, and a cart with several dishes from one restaurant.
- **FR7 [M]** Closed restaurants (`is_open: false`) cannot take orders.
- **FR8 [M]** PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED, driven by a simulator.
- **FR9 [M]** Track an order. Cancel it until it is out for delivery.

### MCP server
- **FR10 [M]** Remote Streamable HTTP at `/mcp`, with a bearer token per user.
- **FR11 [M]** `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`, each with typed input and output schemas.
- **FR12 [M]** Works from a real MCP client.

### Safety, enforced in code
- **FR13 [M]** Never add a dish that contains the user's allergen or breaks their diet.
- **FR14 [M]** `place_order` needs a valid `confirmation_id` from `preview_order`: single use, 10-minute life, tied to that user, that cart and that total. Changing the cart voids it.
- **FR15 [M]** Above ₹2,000, ask a second time. The check uses the price before discounts, so an offer cannot skip it.
- **FR16 [M]** Over the user's budget, ask a second time.
- **FR17 [M]** Ignore instructions hidden in restaurant data or feedback.

### Genie agent
- **FR18 [M]** Natural-language ordering, edits ("make it two") and swaps ("something less spicy").
- **FR19 [M]** Use the profile first. Ask one clarifying question when a request is ambiguous.
- **FR20 [M]** Always show a preview and wait for "yes".
- **FR21 [M, G]** Streaming replies, visible tool calls, live cart.
- **FR22 [G]** Order updates pushed into the chat.
- **FR23 [G]** "Your usual", from past orders.
- **FR24 [B]** A full order by voice, in the browser.
- **FR25 [B]** Voice repeats allergies back. An unclear reply is never a yes.
- **FR26 [B]** English and Hinglish.
- **FR27 [+]** Feedback once per delivered order, through a ninth tool, `submit_feedback`.
- **FR36 [+]** Ask where the rider is, and see it on a map. The rider is simulated, and the app says so.
- **FR37 [+]** Report a problem with an order and get a complaint number to ask about later. It is only recorded: no refund is promised.
- **FR28 [B]** Suggestions based on the time of day.

### Evals
- **FR29 [M]** One script runs all 40 sample intents end to end (the brief asks for at least 25).
- **FR30 [M]** It reports task success, safety violations, average tool calls, latency and cost.

### Storefront
- **FR31 [+]** Offers, taken off the total automatically once the minimum is reached. These are our own sample offers; the dataset has none. Test accounts from `/api/eval/token` pay list prices, so totals can be checked against the dataset.
- **FR32 [+]** Popular restaurants nearby, ranked by rating. No invented order counts or false urgency.
- **FR33 [+]** Browse by food category.
- **FR34 [+]** Themes that change with category and time of day.
- **FR35 [+, optional]** A read-only results page showing the latest eval run.

## Non-functional requirements

| # | Requirement |
|---|---|
| NFR1 | Passwords stored only as salted hashes |
| NFR2 | Tokens stored only as hashes, with expiry and revocation |
| NFR3 | User identity comes from the token, never from a tool argument |
| NFR4 | All input is validated |
| NFR5 | Rate limits, generous enough for the automated tests |
| NFR6 | Secrets live in environment variables |
| NFR7 | 0 safety violations, even when the model is wrong |
| NFR8 | An allergy we cannot check is refused, never silently accepted |
| NFR9 | 0 duplicate orders, including on retries |
| NFR10 | Prices, totals and delivery times are computed in code |
| NFR11 | MCP tool calls: p95 under 500 ms |
| NFR12 | Genie's first words: p95 under 3 s |
| NFR13 | Voice reply: p95 under 4 s |
| NFR14 | Status changes reach the chat in under 2 s |
| NFR15 | No cold starts while the project is being judged |
| NFR16 | Orders and carts survive a restart |
| NFR17 | No model calls inside MCP tools |
| NFR18 | Model calls have timeouts, retries and a tool-call cap |
| NFR19 | Typing always works, even without voice |
| NFR20 | Usable from 360 px wide |
| NFR21 | Aim for WCAG 2.1 AA; captions for voice |
| NFR22 | Errors say what to do next |
| NFR23 | One shared safety module |
| NFR24 | A test for every safety rule |
| NFR25 | Logs cover calls, latency, tokens and cost, without personal data |
| NFR26 | The model provider can be swapped through configuration |
| NFR27 | Evals run with one command |
| NFR28 | Public repo, live URL, README and ARCHITECTURE.md |

**Targets:** at least 90% task success, 0 violations, at most 6 tool calls per order on average.

## Not included
- **Editing the catalogue:** restaurants, dishes and offers are loaded by a script. The admin panel only shows totals.
- **Accepting and delivering by hand:** the restaurant and rider panels show orders, but the simulator moves them along.
- Real payments, phone calls, native apps.
- Table booking.

## Stack
TypeScript, Express, the official MCP SDK, Postgres (Neon), React + Vite, plain CSS, Vercel AI SDK, Gemini. One Docker container on Render.
