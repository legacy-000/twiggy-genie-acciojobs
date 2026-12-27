import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'
import { AppError } from './errors.ts'

/** `owns`: Google runs this mailbox (Gmail or Workspace), so it knows who has it today. For any other address it only checked once, long ago. */
export interface GoogleUser { sub: string; email: string; name: string; owns: boolean }

/**
 * Sign in with Google. The browser gets a signed token (a JWT) from Google and sends it here. We check Google's
 * signature, that the token was made for this app, that it has not expired and that Google confirmed the email.
 */
export class Google {
  constructor(readonly clientId: string, private readonly keys: JWTVerifyGetKey = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'))) {}

  async verify(credential: string): Promise<GoogleUser> {
    const { payload: p } = await jwtVerify(credential, this.keys, { algorithms: ['RS256'], audience: this.clientId, issuer: ['https://accounts.google.com', 'accounts.google.com'], requiredClaims: ['sub', 'exp', 'iat'] })
      .catch(() => { throw new AppError('google_failed', 'Google could not confirm who you are. Try again.', 401) })
    if (p.email_verified !== true || typeof p.email !== 'string') throw new AppError('google_failed', 'Your Google account has no confirmed email.', 401)
    const email = p.email.toLowerCase()
    return { sub: p.sub!, email, owns: email.endsWith('@gmail.com') || (typeof p.hd === 'string' && !!p.hd), name: typeof p.name === 'string' ? p.name.slice(0, 60) : '' }
  }
}
