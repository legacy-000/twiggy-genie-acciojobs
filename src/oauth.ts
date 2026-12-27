import { createHash, randomBytes } from 'node:crypto'
import { InvalidGrantError, InvalidTargetError, UnsupportedGrantTypeError } from '@modelcontextprotocol/sdk/server/auth/errors.js'
import type { OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js'
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js'
import type { Auth } from './auth.ts'
import type { User } from './commerce.ts'
import type { Db } from './db.ts'
import { AppError } from './errors.ts'

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
interface Request { id: string; client_id: string; redirect_uri: string; challenge: string; state: string | null; user_id: string | null }

/**
 * Lets an assistant ask for access instead of the user pasting a token. The SDK checks PKCE, redirect addresses and
 * client secrets; this keeps the requests and asks the user. The result is the same kind of token as before.
 */
export class OAuth implements OAuthServerProvider {
  constructor(private readonly db: Db, private readonly auth: Auth, private readonly origin: string) {}

  readonly clientsStore = {
    getClient: async (id: string) => (await this.db.query<{ data: OAuthClientInformationFull }>('SELECT data FROM oauth_clients WHERE id=$1', [id])).rows[0]?.data,
    registerClient: async (c: any): Promise<OAuthClientInformationFull> => {
      await this.db.query('INSERT INTO oauth_clients (id,data) VALUES ($1,$2::jsonb)', [c.client_id, JSON.stringify(c)])
      return c
    },
  }

  /** Sends the user to our own page. The login cookie is strict, so only a page of ours can read who they are. */
  async authorize(client: OAuthClientInformationFull, p: Parameters<OAuthServerProvider['authorize']>[1], res: Parameters<OAuthServerProvider['authorize']>[2]) {
    this.checkTarget(p.resource)
    const id = randomBytes(24).toString('base64url')
    await this.db.query("DELETE FROM oauth_requests WHERE expires_at < now()")
    await this.db.query("INSERT INTO oauth_requests (id,client_id,redirect_uri,challenge,state,expires_at) VALUES ($1,$2,$3,$4,$5,now() + interval '10 minutes')", [id, client.client_id, p.redirectUri, p.codeChallenge, p.state ?? null])
    res.redirect(302, `${this.origin}/?connect=${id}`)
  }

  /** The name is whatever the assistant calls itself, so the page also shows where the access really goes. */
  async describe(id: string) {
    const r = await this.waiting(id), client = await this.clientsStore.getClient(r.client_id)
    return { name: client?.client_name?.slice(0, 60) || 'An assistant', goes_to: new URL(r.redirect_uri).host || r.redirect_uri }
  }

  async answer(user: User, id: string, allow: boolean) {
    const r = await this.waiting(id), back = new URL(r.redirect_uri), code = randomBytes(32).toString('base64url')
    if (r.state) back.searchParams.set('state', r.state)
    if (allow) {
      const { rows } = await this.db.query("UPDATE oauth_requests SET user_id=$2,code_hash=$3,expires_at=now() + interval '2 minutes' WHERE id=$1 AND user_id IS NULL RETURNING id", [id, user.id, sha(code)])
      if (!rows.length) throw gone()
      back.searchParams.set('code', code)
    } else {
      await this.db.query('DELETE FROM oauth_requests WHERE id=$1', [id])
      back.searchParams.set('error', 'access_denied')
    }
    return { redirect: back.href }
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, code: string) {
    const { rows: [r] } = await this.db.query<Request>('SELECT * FROM oauth_requests WHERE code_hash=$1 AND client_id=$2 AND expires_at>now()', [sha(code), client.client_id])
    if (!r) throw new InvalidGrantError('That code is not valid or has expired.')
    return r.challenge
  }

  async exchangeAuthorizationCode(client: OAuthClientInformationFull, code: string, _verifier?: string, redirectUri?: string, resource?: URL) {
    this.checkTarget(resource)
    // Deleting and reading in one step means a code can only be used once
    const { rows: [r] } = await this.db.query<Request>('DELETE FROM oauth_requests WHERE code_hash=$1 AND client_id=$2 AND expires_at>now() RETURNING *', [sha(code), client.client_id])
    if (!r?.user_id || (redirectUri !== undefined && redirectUri !== r.redirect_uri)) throw new InvalidGrantError('That code is not valid or has expired.')
    const { token, expires_at } = await this.auth.issueToken(r.user_id, 'mcp')
    return { access_token: token, token_type: 'bearer', expires_in: Math.floor((Date.parse(expires_at) - Date.now()) / 1000) }
  }

  // Tokens last 30 days, then the user is asked again
  async exchangeRefreshToken(): Promise<never> { throw new UnsupportedGrantTypeError('Connect again to get a new token.') }

  async verifyAccessToken(token: string) {
    const user = await this.auth.userFor(token, ['mcp'])
    if (!user) throw new InvalidGrantError('That token is not valid.')
    return { token, clientId: '', scopes: [] }
  }

  private checkTarget(resource?: URL) {
    if (resource && resource.origin !== this.origin) throw new InvalidTargetError('This login only gives access to Twiggy.')
  }
  private async waiting(id: string) {
    const { rows: [r] } = await this.db.query<Request>('SELECT * FROM oauth_requests WHERE id=$1 AND user_id IS NULL AND expires_at>now()', [id])
    if (!r) throw gone()
    return r
  }
}
const gone = () => new AppError('request_expired', 'This connection request has expired. Start again from your assistant.', 404)
