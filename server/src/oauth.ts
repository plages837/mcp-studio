import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Express, Request } from 'express';
import type { KeyManager } from './keys.js';
import { timingSafeEqualStr } from './security.js';

export interface OAuthConfig {
  apiKey: string;
  clientId: string;
  clientSecret: string;
  publicBaseUrl?: string;
  persistDir?: string;
  keyManager?: KeyManager;
}

interface AuthCodeRecord {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  expiresAt: number;
  scope: string;
}

interface AccessTokenRecord {
  clientId: string;
  expiresAt: number;
  scope: string;
}

interface RefreshTokenRecord {
  clientId: string;
  expiresAt: number;
  scope: string;
}

const ALLOWED_REDIRECT_PREFIXES = [
  'https://oauth-redirect.googleusercontent.com/',
  'https://gemini.google.com/',
  'https://aistudio.google.com/',
  'http://localhost:',
  'http://127.0.0.1:',
  'http://localhost/',
  'http://127.0.0.1/',
];

function isAllowedRedirectUri(uri: string): boolean {
  try {
    const parsed = new URL(uri);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    return ALLOWED_REDIRECT_PREFIXES.some((prefix) => uri.startsWith(prefix));
  } catch {
    return false;
  }
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function s256Challenge(verifier: string): string {
  return crypto.createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

interface SignedTokenPayload {
  typ: 'at' | 'rt';
  cid: string;
  scp: string;
  iat: number;
  exp: number;
}

const ACCESS_TOKEN_TTL_SEC = 30 * 86_400; // 30 days
const REFRESH_TOKEN_TTL_SEC = 180 * 86_400; // 180 days

function signToken(secret: string, payload: SignedTokenPayload): string {
  const prefix = payload.typ === 'at' ? 'mcp_at' : 'mcp_rt';
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${prefix}.${body}`, 'utf8')
    .digest('base64url');
  return `${prefix}.${body}.${sig}`;
}

function verifySignedToken(
  secret: string,
  token: string,
  expectedTyp: 'at' | 'rt',
  expectedClientId: string
): SignedTokenPayload | null {
  const expectedPrefix = expectedTyp === 'at' ? 'mcp_at' : 'mcp_rt';
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== expectedPrefix) return null;
  const [, body, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(`${expectedPrefix}.${body}`, 'utf8')
    .digest('base64url');
  if (!timingSafeEqualStr(sig, expectedSig)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SignedTokenPayload;
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      payload.typ !== expectedTyp ||
      payload.cid !== expectedClientId ||
      typeof payload.exp !== 'number' ||
      payload.exp <= nowSec
    ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeOrigin(uri: string): string {
  try {
    return new URL(uri).origin;
  } catch {
    return '';
  }
}

export function getRequestBaseUrl(req: Request, override?: string): string {
  if (override && override.trim()) {
    return override.trim().replace(/\/+$/, '');
  }
  const xfProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const proto = xfProto === 'https' || xfProto === 'http' ? xfProto : req.protocol;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '127.0.0.1')
    .split(',')[0]
    .trim();
  return `${proto}://${host}`;
}

export class AuthStore {
  private codes = new Map<string, AuthCodeRecord>();
  private tokens = new Map<string, AccessTokenRecord>();
  private refreshTokens = new Map<string, RefreshTokenRecord>();
  private tokenFile: string | null;

  constructor(private cfg: OAuthConfig) {
    if (cfg.persistDir) {
      fs.mkdirSync(cfg.persistDir, { recursive: true });
      this.tokenFile = path.join(cfg.persistDir, 'oauth-tokens.json');
      this.loadTokens();
    } else {
      this.tokenFile = null;
    }
  }

  private loadTokens(): void {
    if (!this.tokenFile || !fs.existsSync(this.tokenFile)) return;
    try {
      const data = JSON.parse(fs.readFileSync(this.tokenFile, 'utf8')) as {
        tokens?: Record<string, AccessTokenRecord>;
        refreshTokens?: Record<string, RefreshTokenRecord>;
      };
      const now = Date.now();
      for (const [k, v] of Object.entries(data.tokens || {})) {
        if (v && v.expiresAt > now) this.tokens.set(k, v);
      }
      for (const [k, v] of Object.entries(data.refreshTokens || {})) {
        if (v && v.expiresAt > now) this.refreshTokens.set(k, v);
      }
    } catch {
      // ignore corrupted token cache
    }
  }

  private saveTokens(): void {
    if (!this.tokenFile) return;
    try {
      const payload = {
        tokens: Object.fromEntries(this.tokens),
        refreshTokens: Object.fromEntries(this.refreshTokens),
      };
      const tmp = `${this.tokenFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmp, this.tokenFile);
    } catch {
      // non-fatal
    }
  }

  private cleanup(): void {
    const now = Date.now();
    let changed = false;
    for (const [k, v] of this.codes) {
      if (v.expiresAt <= now) this.codes.delete(k);
    }
    for (const [k, v] of this.tokens) {
      if (v.expiresAt <= now) {
        this.tokens.delete(k);
        changed = true;
      }
    }
    for (const [k, v] of this.refreshTokens) {
      if (v.expiresAt <= now) {
        this.refreshTokens.delete(k);
        changed = true;
      }
    }
    if (changed) this.saveTokens();
  }

  isValidAccessToken(token: string): boolean {
    if (!token) return false;
    if (timingSafeEqualStr(token, this.cfg.apiKey)) {
      return true;
    }
    if (verifySignedToken(this.cfg.clientSecret, token, 'at', this.cfg.clientId)) {
      return true;
    }
    this.cleanup();
    const record = this.tokens.get(sha256Hex(token));
    return Boolean(record && record.expiresAt > Date.now());
  }

  issueCode(rec: Omit<AuthCodeRecord, 'expiresAt'>): string {
    this.cleanup();
    const code = crypto.randomBytes(32).toString('base64url');
    this.codes.set(sha256Hex(code), {
      ...rec,
      expiresAt: Date.now() + 60_000,
    });
    return code;
  }

  consumeCode(code: string): AuthCodeRecord | null {
    this.cleanup();
    const key = sha256Hex(code);
    const rec = this.codes.get(key) ?? null;
    if (rec) this.codes.delete(key);
    if (!rec || rec.expiresAt <= Date.now()) return null;
    return rec;
  }

  issueTokenPair(clientId: string, scope: string): {
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
  } {
    this.cleanup();
    const nowSec = Math.floor(Date.now() / 1000);
    const expiresIn = ACCESS_TOKEN_TTL_SEC;
    const accessToken = signToken(this.cfg.clientSecret, {
      typ: 'at',
      cid: clientId,
      scp: scope,
      iat: nowSec,
      exp: nowSec + ACCESS_TOKEN_TTL_SEC,
    });
    const refreshToken = signToken(this.cfg.clientSecret, {
      typ: 'rt',
      cid: clientId,
      scp: scope,
      iat: nowSec,
      exp: nowSec + REFRESH_TOKEN_TTL_SEC,
    });
    this.tokens.set(sha256Hex(accessToken), {
      clientId,
      scope,
      expiresAt: (nowSec + ACCESS_TOKEN_TTL_SEC) * 1000,
    });
    this.refreshTokens.set(sha256Hex(refreshToken), {
      clientId,
      scope,
      expiresAt: (nowSec + REFRESH_TOKEN_TTL_SEC) * 1000,
    });
    this.saveTokens();
    return { accessToken, refreshToken, expiresIn };
  }

  consumeRefreshToken(refreshToken: string): RefreshTokenRecord | null {
    this.cleanup();
    const key = sha256Hex(refreshToken);
    const rec = this.refreshTokens.get(key) ?? null;
    if (rec && rec.expiresAt > Date.now()) {
      return rec;
    }
    const signed = verifySignedToken(this.cfg.clientSecret, refreshToken, 'rt', this.cfg.clientId);
    if (signed) {
      return {
        clientId: signed.cid,
        scope: signed.scp,
        expiresAt: signed.exp * 1000,
      };
    }
    return null;
  }
}

export function mountOAuthRoutes(app: Express, cfg: OAuthConfig, store: AuthStore): void {
  app.get(/^\/\.well-known\/oauth-protected-resource(?:\/.*)?$/, (req, res) => {
    const base = getRequestBaseUrl(req, cfg.publicBaseUrl);
    const suffix = req.path.slice('/.well-known/oauth-protected-resource'.length);
    const modeMatch = suffix.match(/\/mcp\/(default|auto|turbo)\/?$/i);
    const resource = modeMatch ? `${base}/mcp/${modeMatch[1].toLowerCase()}` : `${base}/mcp`;
    res.json({
      resource,
      authorization_servers: [base],
      bearer_methods_supported: ['header'],
      scopes_supported: ['files'],
    });
  });

  app.get(/^\/\.well-known\/oauth-authorization-server(?:\/.*)?$/, (req, res) => {
    const base = getRequestBaseUrl(req, cfg.publicBaseUrl);
    res.json({
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
      scopes_supported: ['files'],
    });
  });

  app.get('/oauth/authorize', (req, res) => {
    const clientId = String(req.query.client_id || '');
    const redirectUri = String(req.query.redirect_uri || '');
    const responseType = String(req.query.response_type || '');
    const state = String(req.query.state || '');
    const scope = String(req.query.scope || 'files');
    const codeChallenge = String(req.query.code_challenge || '');
    const codeChallengeMethod = String(req.query.code_challenge_method || '');

    const redirectOrigin = safeOrigin(redirectUri);
    console.log(
      `[MCP AUTH] ${new Date().toISOString()} oauth_authorize_get redirect_host=${redirectOrigin || 'invalid'} pkce=${codeChallenge ? 'yes' : 'no'}`
    );

    if (!timingSafeEqualStr(clientId, cfg.clientId)) {
      res.status(400).send('Invalid client_id');
      return;
    }
    if (responseType !== 'code') {
      res.status(400).send('Unsupported response_type (expected code)');
      return;
    }
    if (!isAllowedRedirectUri(redirectUri)) {
      res.status(400).send('Redirect URI is not allowed');
      return;
    }
    if (codeChallenge && (codeChallengeMethod !== 'S256' || codeChallenge.length < 43)) {
      res.status(400).send('If PKCE code_challenge is provided, method must be S256');
      return;
    }

    const base = getRequestBaseUrl(req, cfg.publicBaseUrl);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${redirectOrigin}; frame-ancestors 'none'`
    );
    res.type('html').send(`<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Авторизация MCP</title>
  <style>
    body{font-family:system-ui,sans-serif;background:#090d16;color:#e2e8f0;display:grid;place-items:center;min-height:100vh;margin:0;padding:16px;box-sizing:border-box}
    form{background:rgba(15,23,42,.92);border:1px solid rgba(148,163,184,.22);border-radius:20px;padding:28px;width:100%;max-width:380px;box-sizing:border-box;box-shadow:0 24px 60px rgba(0,0,0,.45)}
    h1{font-size:20px;margin:0 0 8px}
    p{font-size:14px;color:#94a3b8;line-height:1.45;margin:0 0 18px}
    label{display:block;font-size:13px;margin-bottom:6px;color:#cbd5e1}
    input[type=password]{width:100%;padding:11px 12px;border-radius:12px;border:1px solid #334155;background:#020617;color:#f8fafc;box-sizing:border-box;margin-bottom:16px;font-size:14px}
    button{width:100%;padding:12px;border:0;border-radius:12px;background:linear-gradient(135deg,#34d399,#22d3ee);color:#020617;font-weight:700;cursor:pointer;font-size:14px}
  </style>
</head>
<body>
  <form method="POST" action="${escapeHtml(base)}/oauth/authorize">
    <h1>Подключение к MCP Studio</h1>
    <p>Введите локальный <b>MCP_API_KEY</b> из файла <code>.env</code>, чтобы разрешить Gemini доступ к выбранной папке.</p>
    <input type="hidden" name="client_id" value="${escapeHtml(clientId)}">
    <input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}">
    <input type="hidden" name="state" value="${escapeHtml(state)}">
    <input type="hidden" name="scope" value="${escapeHtml(scope)}">
    <input type="hidden" name="code_challenge" value="${escapeHtml(codeChallenge)}">
    <label for="api_key">MCP API Key</label>
    <input id="api_key" type="password" name="api_key" required autocomplete="off">
    <button type="submit">Разрешить доступ</button>
  </form>
</body>
</html>`);
  });

  app.post('/oauth/authorize', (req, res) => {
    const clientId = String(req.body?.client_id || '');
    const redirectUri = String(req.body?.redirect_uri || '');
    const state = String(req.body?.state || '');
    const scope = String(req.body?.scope || 'files');
    const codeChallenge = String(req.body?.code_challenge || '');
    const apiKey = String(req.body?.api_key || '');

    if (!timingSafeEqualStr(clientId, cfg.clientId) || !isAllowedRedirectUri(redirectUri)) {
      res.status(400).send('Invalid authorization request');
      return;
    }
    if (codeChallenge && codeChallenge.length < 43) {
      res.status(400).send('Invalid code_challenge');
      return;
    }
    const keyOk = cfg.keyManager
      ? cfg.keyManager.verify(apiKey, 'admin').ok
      : timingSafeEqualStr(apiKey, cfg.apiKey);
    if (!keyOk) {
      console.log(`[MCP AUTH] ${new Date().toISOString()} oauth_authorize status=denied`);
      res.status(403).send('Invalid MCP_API_KEY');
      return;
    }

    const code = store.issueCode({ clientId, redirectUri, codeChallenge, scope });
    const target = new URL(redirectUri);
    target.searchParams.set('code', code);
    if (state) target.searchParams.set('state', state);

    console.log(`[MCP AUTH] ${new Date().toISOString()} oauth_authorize status=ok redirect_host=${safeOrigin(redirectUri)}`);
    res.redirect(302, target.toString());
  });

  app.post('/oauth/token', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');

    const grantType = String(req.body?.grant_type || '');
    const code = String(req.body?.code || '');
    const redirectUri = String(req.body?.redirect_uri || '');
    const codeVerifier = String(req.body?.code_verifier || '');
    const refreshTokenInput = String(req.body?.refresh_token || '');

    let clientId = String(req.body?.client_id || '');
    let clientSecret = String(req.body?.client_secret || '');

    const authHeader = String(req.headers.authorization || '');
    if (authHeader.toLowerCase().startsWith('basic ')) {
      try {
        const decoded = Buffer.from(authHeader.slice(6).trim(), 'base64').toString('utf8');
        const idx = decoded.indexOf(':');
        if (idx !== -1) {
          clientId = decodeURIComponent(decoded.slice(0, idx));
          clientSecret = decodeURIComponent(decoded.slice(idx + 1));
        }
      } catch {
        res.status(401).json({ error: 'invalid_client' });
        return;
      }
    }

    if (!timingSafeEqualStr(clientId, cfg.clientId) || !timingSafeEqualStr(clientSecret, cfg.clientSecret)) {
      console.log(`[MCP AUTH] ${new Date().toISOString()} oauth_token status=invalid_client`);
      res.status(401).json({ error: 'invalid_client' });
      return;
    }

    if (grantType === 'refresh_token') {
      const rec = store.consumeRefreshToken(refreshTokenInput);
      if (!rec || rec.clientId !== clientId) {
        console.log(`[MCP AUTH] ${new Date().toISOString()} oauth_token grant=refresh_token status=invalid_grant`);
        res.status(400).json({ error: 'invalid_grant' });
        return;
      }
      const { accessToken, refreshToken, expiresIn } = store.issueTokenPair(clientId, rec.scope);
      console.log(`[MCP AUTH] ${new Date().toISOString()} oauth_token grant=refresh_token status=ok`);
      res.json({
        access_token: accessToken,
        refresh_token: refreshToken,
        token_type: 'Bearer',
        expires_in: expiresIn,
        scope: rec.scope,
      });
      return;
    }

    if (grantType !== 'authorization_code') {
      res.status(400).json({ error: 'unsupported_grant_type' });
      return;
    }

    const record = store.consumeCode(code);
    if (!record || record.clientId !== clientId || record.redirectUri !== redirectUri) {
      console.log(`[MCP AUTH] ${new Date().toISOString()} oauth_token status=invalid_grant`);
      res.status(400).json({ error: 'invalid_grant' });
      return;
    }

    if (record.codeChallenge) {
      if (!codeVerifier || !timingSafeEqualStr(s256Challenge(codeVerifier), record.codeChallenge)) {
        console.log(`[MCP AUTH] ${new Date().toISOString()} oauth_token status=invalid_pkce`);
        res.status(400).json({ error: 'invalid_grant', error_description: 'PKCE verification failed' });
        return;
      }
    }

    const { accessToken, refreshToken, expiresIn } = store.issueTokenPair(clientId, record.scope);
    console.log(`[MCP AUTH] ${new Date().toISOString()} oauth_token grant=authorization_code status=ok`);
    res.json({
      access_token: accessToken,
      refresh_token: refreshToken,
      token_type: 'Bearer',
      expires_in: expiresIn,
      scope: record.scope,
    });
  });
}
