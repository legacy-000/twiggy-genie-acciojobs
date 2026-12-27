export interface User { name: string; email: string; diet: string; allergens: string[]; city: string; address: string; budget: number | null; lat: number; lng: number }
export interface Dish { dish_id: string; name: string; price: number; veg_type: 'veg' | 'egg' | 'nonveg'; spice_level: number; rating: number; eta_minutes: number | null; allergens: string[] }
export interface Restaurant { restaurant_id: string; name: string; cuisine: string; rating: number; travel_minutes: number | null; offer: string | null; is_open: boolean }
export interface Found extends Restaurant { eta_minutes: number; matching_dishes: Dish[] }
export interface Item { dish_id: string; name: string; quantity: number; unit_price: number; line_total: number }
export interface Cart { restaurant: { restaurant_id: string; name: string } | null; items: Item[]; subtotal: number; discount: number; total: number; eta_minutes: number | null; delivery_address: string; over_budget_by: number; budget: number | null }
/** second holds the reasons when a large or over-budget order needs another yes. Previews made by Genie carry no id. */
export interface Preview extends Cart { confirmation_id?: string; second?: string[] }
export interface Added { id: number; by: string; dish: string; quantity: number; gone?: boolean; mine?: boolean }
export interface Group { code: string; restaurant: string; members: string[]; added: Added[] }
export interface Rider { simulated: boolean; seen_minutes_ago: number | null; lat: number; lng: number; distance_km: number; minutes_away: number; from: { lat: number; lng: number }; to: { lat: number; lng: number } }
export interface Order { order_id: string; status: string; restaurant: { restaurant_id: string; name: string }; items: Item[]; subtotal: number; discount: number; total: number; delivery_address: string; placed_at: string; minutes_left: number; can_cancel: boolean; rider: Rider | null; delivery?: { rider: string; code: string | null; picked_up_at: string | null } | null; arrival?: { at: string; late: boolean } | null }
export interface Menu { restaurant: Restaurant; dishes: Dish[]; not_suitable_for_you: { dish_id: string; name: string; reason: string }[] }
export interface Search { total_found: number; restaurants: Found[]; hidden_for_safety: { dishes: number; reasons: string[] } }
export type ChatEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool'; id: string; name: string; input: any }
  | { type: 'tool_result'; id: string; name: string; ok: boolean; data: any }
  | { type: 'error'; message: string }
  | { type: 'done'; tool_calls: number }

export class ApiError extends Error { constructor(readonly code: string, message: string) { super(message) } }

async function request(method: string, path: string, body?: unknown, token?: string) {
  let res: Response
  try {
    res = await fetch(path, { method, headers: { ...(body !== undefined && { 'content-type': 'application/json' }), ...(token && { authorization: `Bearer ${token}` }) }, body: body === undefined ? undefined : JSON.stringify(body) })
  } catch { throw new ApiError('offline', 'Twiggy can’t be reached. Check your connection and try again.') }
  if (res.ok) return res
  const e = await res.json().catch(() => null)
  throw new ApiError(e?.error?.code ?? 'failed', e?.error?.message ?? 'Something went wrong. Try again.')
}
export async function api<T>(method: string, path: string, body?: unknown, token?: string): Promise<T> {
  const res = await request(method, path, body, token)
  return res.status === 204 ? (undefined as T) : res.json()
}

/** Reads Genie's reply as it is written, one JSON event per line. */
export async function chat(message: string, on: (e: ChatEvent) => void, here?: { city: string; address: string; lat: number; lng: number }) {
  const reader = (await request('POST', '/api/chat', { message, here })).body!.pipeThrough(new TextDecoderStream()).getReader()
  let rest = '', finished = false
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    const lines = (rest + value).split('\n')
    rest = lines.pop()!
    for (const l of lines) if (l) { const e = JSON.parse(l) as ChatEvent; finished ||= e.type === 'done' || e.type === 'error'; on(e) }
  }
  if (!finished) throw new ApiError('cut_off', 'The connection dropped. Check your ticket before trying again.')
}
export const rs = (n: number) => '₹' + n.toLocaleString('en-IN')
export const plain = (name: string) => name.replace(/ \(.*/, '')
export const say = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Try again.')
