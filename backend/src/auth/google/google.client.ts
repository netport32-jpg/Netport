import { Injectable } from '@nestjs/common';
import axios from 'axios';
import jwt from 'jsonwebtoken';
import { createHash, createPublicKey, type JsonWebKey, type KeyObject } from 'node:crypto';
import { env } from '../../config/env';
import { safeEqualHex } from '../../common/crypto';

export interface GoogleAccount {
  /** Google's permanent id for this account. */
  subject: string;
  email: string;
  emailVerified: boolean;
}

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
/** How often an unknown key id may make us ask Google for its keys again. */
const KEYS_RETRY_MS = 60_000;
const KEYS_MAX_MS = 24 * 3_600_000;

/** OpenID Connect with Google: authorization code, PKCE and a signed ID token. Any doubt is an error. */
@Injectable()
export class GoogleClient {
  /** Fixed on purpose: no setting can point sign-in at another server. Tests replace it with a local one. */
  endpoints = {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    keys: 'https://www.googleapis.com/oauth2/v3/certs',
  };
  private readonly issuers = ['https://accounts.google.com', 'accounts.google.com'] as const;
  private keys = new Map<string, KeyObject>();
  private keysAskedAt = 0;
  private keysUntil = 0;

  get enabled(): boolean {
    return !!env.GOOGLE_CLIENT_ID && !!env.GOOGLE_CLIENT_SECRET;
  }

  /** The one return address registered with Google. */
  get redirectUri(): string {
    return `${env.API_PUBLIC_URL.replace(/\/$/, '')}/auth/google/callback`;
  }

  authorizeUrl(p: { state: string; nonce: string; pkceVerifier: string }): string {
    const url = new URL(this.endpoints.authorize);
    url.search = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID!,
      redirect_uri: this.redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state: p.state,
      nonce: p.nonce,
      code_challenge: createHash('sha256').update(p.pkceVerifier).digest('base64url'),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    }).toString();
    return url.toString();
  }

  /** Trades the code for the person's identity. The access token that comes with it is not kept or used. */
  async exchange(code: string, pkceVerifier: string, nonce: string): Promise<GoogleAccount> {
    const res = await axios.post<{ id_token?: unknown }>(
      this.endpoints.token,
      new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: env.GOOGLE_CLIENT_ID!,
        client_secret: env.GOOGLE_CLIENT_SECRET!,
        redirect_uri: this.redirectUri,
        code_verifier: pkceVerifier,
      }).toString(),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 10_000, maxRedirects: 0, maxContentLength: 64 * 1024, validateStatus: () => true },
    );
    // Only the status: the body of a refusal can repeat what we sent.
    if (res.status !== 200 || typeof res.data?.id_token !== 'string') throw new Error(`Google refused the sign-in code (HTTP ${res.status})`);
    return this.verifyIdToken(res.data.id_token, nonce);
  }

  async verifyIdToken(idToken: string, nonce: string): Promise<GoogleAccount> {
    const head = jwt.decode(idToken, { complete: true })?.header;
    if (!head || head.alg !== 'RS256' || !head.kid) throw new Error('Google ID token: unexpected signature type');
    const claims = jwt.verify(idToken, await this.key(head.kid), {
      algorithms: ['RS256'],
      audience: env.GOOGLE_CLIENT_ID!,
      issuer: [...this.issuers],
      clockTolerance: 60,
    }) as jwt.JwtPayload;
    if (typeof claims.exp !== 'number') throw new Error('Google ID token: no expiry');
    if (Array.isArray(claims.aud) && claims.aud.length > 1 && claims.azp !== env.GOOGLE_CLIENT_ID) throw new Error('Google ID token: made for another app');
    if (claims.azp !== undefined && claims.azp !== env.GOOGLE_CLIENT_ID) throw new Error('Google ID token: made for another app');
    if (typeof claims.nonce !== 'string' || !safeEqualHex(sha256(claims.nonce), sha256(nonce))) throw new Error('Google ID token: wrong nonce');
    if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255) throw new Error('Google ID token: no account id');
    if (typeof claims.email !== 'string' || !claims.email.includes('@') || claims.email.length > 320) throw new Error('Google ID token: no email');
    return { subject: claims.sub, email: claims.email.toLowerCase(), emailVerified: claims.email_verified === true };
  }

  private async key(kid: string): Promise<KeyObject> {
    const now = Date.now();
    const known = now < this.keysUntil ? this.keys.get(kid) : undefined;
    if (known) return known;
    // Google changes its keys now and then; a made-up id must not make us ask every time.
    if (now >= this.keysUntil || now - this.keysAskedAt > KEYS_RETRY_MS) await this.loadKeys();
    const key = this.keys.get(kid);
    if (!key) throw new Error('Google ID token: signed with an unknown key');
    return key;
  }

  private async loadKeys(): Promise<void> {
    const res = await axios.get<{ keys?: (JsonWebKey & { kid?: string; use?: string })[] }>(this.endpoints.keys, { timeout: 10_000, maxRedirects: 0, maxContentLength: 256 * 1024 });
    const next = new Map<string, KeyObject>();
    for (const k of res.data.keys ?? []) if (k.kid && k.kty === 'RSA' && (!k.use || k.use === 'sig')) next.set(k.kid, createPublicKey({ key: k, format: 'jwk' }));
    const maxAge = Number(/max-age=(\d+)/.exec(String(res.headers['cache-control'] ?? ''))?.[1] ?? 300) * 1000;
    this.keys = next;
    this.keysAskedAt = Date.now();
    this.keysUntil = this.keysAskedAt + Math.min(Math.max(maxAge, KEYS_RETRY_MS), KEYS_MAX_MS);
  }
}
