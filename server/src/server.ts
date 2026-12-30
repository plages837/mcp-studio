import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import express, { type NextFunction, type Request, type Response } from 'express';
import { mountDashboardApi } from './dashboard-api.js';
import { KeyManager } from './keys.js';
import { AuthStore, getRequestBaseUrl, mountOAuthRoutes } from './oauth.js';
import { type PermissionMode, RuntimeManager } from './runtime.js';
import { buildServerInstructions, registerFileTools } from './tools.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_DIR = path.resolve(__dirname, '..');

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3847);
const ALLOWED_ROOT = process.env.ALLOWED_ROOT || '';
const MCP_API_KEY = process.env.MCP_API_KEY || '';
const OAUTH_CLIENT_ID = process.env.OAUTH_CLIENT_ID || 'mcp-studio';
const OAUTH_CLIENT_SECRET = process.env.OAUTH_CLIENT_SECRET || '';
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || '';

if (!ALLOWED_ROOT) {
  console.error('FATAL: ALLOWED_ROOT is required in .env');
  process.exit(1);
}
if (!MCP_API_KEY || MCP_API_KEY === 'CHANGE_ME' || MCP_API_KEY.length < 16) {
  console.error('FATAL: MCP_API_KEY must be set to a strong secret (>= 16 chars) in .env');
  process.exit(1);
}
if (!OAUTH_CLIENT_SECRET || OAUTH_CLIENT_SECRET === 'CHANGE_ME' || OAUTH_CLIENT_SECRET.length < 16) {
  console.error('FATAL: OAUTH_CLIENT_SECRET must be set to a strong secret (>= 16 chars) in .env');
  process.exit(1);
}

const dataDir = path.join(PROJECT_DIR, 'data');
const runtime = new RuntimeManager(PROJECT_DIR, ALLOWED_ROOT, process.env.MCP_PERMISSION_MODE);
const keyManager = new KeyManager(dataDir, MCP_API_KEY);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '4mb' }));
app.use(express.urlencoded({ extended: false }));

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

const oauthConfig = {
  apiKey: MCP_API_KEY,
  clientId: OAUTH_CLIENT_ID,
  clientSecret: OAUTH_CLIENT_SECRET,
  publicBaseUrl: PUBLIC_BASE_URL || undefined,
  persistDir: dataDir,
  keyManager,
};
const authStore = new AuthStore(oauthConfig);

function isAllowedPublicOrigin(origin: string, req: Request): boolean {
  try {
    const parsed = new URL(origin);
    const isLocal =
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '::1';
    const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    const sameHost = parsed.host.toLowerCase() === expectedHost;
    return STATIC_ALLOWED_ORIGINS.has(parsed.origin) || STATIC_ALLOWED_ORIGINS.has(origin) || isLocal || sameHost;
  } catch {
    return false;
  }
}

function applyPublicCors(req: Request, res: Response, next: NextFunction): void {
  const origin = String(req.headers.origin || '');
  if (origin && isAllowedPublicOrigin(origin, req)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Cache-Control');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
  }
  next();
}

app.options('/health', applyPublicCors, (_req, res) => {
  res.status(204).end();
});

app.get('/health', applyPublicCors, (_req, res) => {
  res.json({
    ok: true,
    transport: 'streamable-http',
    mode: runtime.getMode(),
    keysCount: keyManager.listKeys().filter((k) => k.status === 'active').length,
  });
});

mountOAuthRoutes(app, oauthConfig, authStore);
mountDashboardApi(app, runtime, oauthConfig, keyManager, PROJECT_DIR);

// Serve Control Center PWA (PC + Phone) at /app/
const appDir = path.join(PROJECT_DIR, 'public', 'app');
app.use(
  '/app',
  applyPublicCors,
  (req, res, next) => {
    if (req.path === '/' && !req.originalUrl.split('?')[0].endsWith('/')) {
      const base = req.headers['x-forwarded-host'] && PUBLIC_BASE_URL ? PUBLIC_BASE_URL.replace(/\/+$/, '') : '';
      res.redirect(302, `${base}/app/`);
      return;
    }
    if (req.path === '/version.json') {
      res.setHeader('Cache-Control', 'no-store');
    }
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'self'"
    );
    next();
  },
  express.static(appDir, { index: 'index.html', maxAge: 0, redirect: false })
);

app.get('/', (req, res) => {
  const base = req.headers['x-forwarded-host'] && PUBLIC_BASE_URL ? PUBLIC_BASE_URL.replace(/\/+$/, '') : '';
  res.redirect(302, `${base}/app/`);
});

const STATIC_ALLOWED_ORIGINS = new Set([
  'https://gemini.google.com',
  'https://aistudio.google.com',
  'https://oauth-redirect.googleusercontent.com',
  'http://tauri.localhost',
  'https://tauri.localhost',
  'tauri://localhost',
]);

function validateOrigin(req: Request, res: Response, next: NextFunction): void {
  const origin = req.headers.origin;
  if (!origin) {
    next();
    return;
  }
  try {
    const parsed = new URL(origin);
    const isLocal =
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '::1';
    const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    const sameHost = parsed.host.toLowerCase() === expectedHost;

    if (STATIC_ALLOWED_ORIGINS.has(parsed.origin) || STATIC_ALLOWED_ORIGINS.has(origin) || isLocal || sameHost) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-API-Key, Mcp-Session-Id, MCP-Protocol-Version'
      );
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      next();
      return;
    }
  } catch {
    // fall through to 403
  }
  res.status(403).json({ error: 'Forbidden origin' });
}

function extractToken(req: Request): string {
  const auth = String(req.headers.authorization || '').trim();
  if (auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  const apiKey = req.headers['x-api-key'];
  if (typeof apiKey === 'string' && apiKey.trim()) {
    return apiKey.trim();
  }
  return '';
}

const VALID_ROUTE_MODES = new Set<PermissionMode>(['default', 'auto', 'turbo']);

function parseModeParam(raw: unknown): PermissionMode | null {
  if (typeof raw !== 'string') return null;
  const lower = raw.toLowerCase() as PermissionMode;
  return VALID_ROUTE_MODES.has(lower) ? lower : null;
}

function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractToken(req);
  const validKey = keyManager.verify(token, 'mcp').ok;
  const validOauth = authStore.isValidAccessToken(token);
  if (!validKey && !validOauth) {
    const base = getRequestBaseUrl(req, oauthConfig.publicBaseUrl);
    let origin = base;
    let basePath = '';
    try {
      const parsed = new URL(base);
      origin = parsed.origin;
      basePath = parsed.pathname.replace(/\/+$/, '');
    } catch {
      // keep fallback
    }
    const reqMode = parseModeParam(req.params?.mode);
    const metaUrl = `${origin}/.well-known/oauth-protected-resource${basePath}/mcp${reqMode ? `/${reqMode}` : ''}`;
    const errParam = token ? 'error="invalid_token", ' : '';
    res.setHeader(
      'WWW-Authenticate',
      `Bearer ${errParam}resource_metadata="${metaUrl}"`
    );
    console.log(
      `[MCP AUTH] ${new Date().toISOString()} /mcp${reqMode ? `/${reqMode}` : ''} status=unauthorized reason=${token ? 'invalid_token' : 'missing_token'}`
    );
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  next();
}

async function handleMcpPost(req: Request, res: Response, modeOverride?: PermissionMode): Promise<void> {
  const publicBase = getRequestBaseUrl(req, oauthConfig.publicBaseUrl);
  const server = new McpServer(
    {
      name: 'local-files-mcp',
      version: '1.4.0',
    },
    {
      instructions: buildServerInstructions(runtime, modeOverride),
    }
  );
  registerFileTools(server, runtime, modeOverride, publicBase);

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  res.on('close', () => {
    void transport.close();
    void server.close();
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error('[MCP ERROR]', err instanceof Error ? err.message : String(err));
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: { code: -32603, message: 'Internal server error' },
        id: null,
      });
    }
  }
}

app.options('/mcp', validateOrigin, (_req, res) => {
  res.status(204).end();
});

app.options('/mcp/:mode', validateOrigin, (_req, res) => {
  res.status(204).end();
});

app.post('/mcp', validateOrigin, requireAuth, async (req, res) => {
  await handleMcpPost(req, res);
});

app.post('/mcp/:mode', validateOrigin, requireAuth, async (req, res) => {
  const modeOverride = parseModeParam(req.params.mode);
  if (!modeOverride) {
    res.status(404).json({ error: 'Unknown MCP mode. Expected default, auto, or turbo.' });
    return;
  }
  await handleMcpPost(req, res, modeOverride);
});

app.get('/mcp', (_req, res) => {
  res.setHeader('Allow', 'POST, OPTIONS');
  res.status(405).json({ error: 'Method Not Allowed (stateless Streamable HTTP accepts POST)' });
});

app.get('/mcp/:mode', (req, res) => {
  if (!parseModeParam(req.params.mode)) {
    res.status(404).json({ error: 'Unknown MCP mode.' });
    return;
  }
  res.setHeader('Allow', 'POST, OPTIONS');
  res.status(405).json({ error: 'Method Not Allowed (stateless Streamable HTTP accepts POST)' });
});

app.delete('/mcp', (_req, res) => {
  res.setHeader('Allow', 'POST, OPTIONS');
  res.status(405).json({ error: 'Method Not Allowed' });
});

app.delete('/mcp/:mode', (req, res) => {
  if (!parseModeParam(req.params.mode)) {
    res.status(404).json({ error: 'Unknown MCP mode.' });
    return;
  }
  res.setHeader('Allow', 'POST, OPTIONS');
  res.status(405).json({ error: 'Method Not Allowed' });
});

app.listen(PORT, HOST, () => {
  console.log(`[MCP SERVER] Listening on http://${HOST}:${PORT}/mcp`);
  console.log(`[MCP STUDIO] UI available at http://${HOST}:${PORT}/app/`);
  console.log(`[MCP SERVER] ALLOWED_ROOT=${runtime.getAllowedRoot()}`);
  console.log(`[MCP SERVER] MODE=${runtime.getMode()}`);
  console.log('[MCP SERVER] Auth enabled (Multi-Key mcp/admin + Pairing + OAuth 2.0 PKCE + UI Session)');
});
