import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Express, NextFunction, Request, Response } from 'express';
import type { KeyManager } from './keys.js';
import { getRequestBaseUrl, type OAuthConfig } from './oauth.js';
import type { RuntimeManager } from './runtime.js';
import { timingSafeEqualStr } from './security.js';
import { ALLOWLISTED_COMMANDS, buildGeminiPrompt, buildPermissionPolicy } from './tools.js';
import type { TunnelManager } from './tunnel.js';

const UI_COOKIE_NAME = 'mcp_ui_session';
const SESSION_TTL_MS = 30 * 86_400_000;

const ALLOWED_DESKTOP_ORIGINS = new Set([
  'http://tauri.localhost',
  'https://tauri.localhost',
  'tauri://localhost',
]);

interface UiSession {
  createdAt: number;
  expiresAt: number;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function parseCookies(req: Request): Record<string, string> {
  const raw = String(req.headers.cookie || '');
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

function isHttpsRequest(req: Request): boolean {
  const xfProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  return xfProto === 'https' || req.secure;
}

function isAllowedApiOrigin(origin: string, req: Request): boolean {
  if (!origin) return true;
  if (ALLOWED_DESKTOP_ORIGINS.has(origin)) return true;
  try {
    const parsed = new URL(origin);
    const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    return (
      parsed.host.toLowerCase() === expectedHost ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1'
    );
  } catch {
    return false;
  }
}

class UiSessionStore {
  private sessions = new Map<string, UiSession>();
  private filePath: string;

  constructor(persistDir: string) {
    fs.mkdirSync(persistDir, { recursive: true });
    this.filePath = path.join(persistDir, 'ui-sessions.json');
    this.load();
  }

  private load(): void {
    if (!fs.existsSync(this.filePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Record<string, UiSession>;
      const now = Date.now();
      for (const [k, v] of Object.entries(parsed)) {
        if (v && v.expiresAt > now) this.sessions.set(k, v);
      }
    } catch {
      // ignore
    }
  }

  private save(): void {
    try {
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.sessions)), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      // ignore
    }
  }

  create(): string {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    this.sessions.set(sha256Hex(token), { createdAt: now, expiresAt: now + SESSION_TTL_MS });
    this.save();
    return token;
  }

  isValid(token: string): boolean {
    if (!token) return false;
    const key = sha256Hex(token);
    const rec = this.sessions.get(key);
    if (!rec) return false;
    if (rec.expiresAt <= Date.now()) {
      this.sessions.delete(key);
      this.save();
      return false;
    }
    return true;
  }

  revoke(token: string): void {
    if (!token) return;
    if (this.sessions.delete(sha256Hex(token))) {
      this.save();
    }
  }
}

function listWindowsDrives(): Array<{ name: string; path: string }> {
  const drives: Array<{ name: string; path: string }> = [];
  for (let code = 67; code <= 90; code++) {
    const letter = String.fromCharCode(code);
    const drivePath = `${letter}:\\`;
    try {
      if (fs.existsSync(drivePath)) {
        drives.push({ name: `${letter}:`, path: drivePath });
      }
    } catch {
      // skip
    }
  }
  return drives;
}

function browseDirectories(targetPath?: string) {
  if (!targetPath || !targetPath.trim()) {
    if (process.platform === 'win32') {
      return {
        current: '',
        parent: null as string | null,
        entries: listWindowsDrives(),
      };
    }
    targetPath = '/';
  }

  const resolved = path.resolve(targetPath.trim());
  const stat = fs.statSync(resolved);
  if (!stat.isDirectory()) {
    throw new Error('Selected path is not a directory');
  }

  const dirents = fs.readdirSync(resolved, { withFileTypes: true });
  const entries: Array<{ name: string; path: string }> = [];

  for (const d of dirents) {
    if (!d.isDirectory()) continue;
    if (d.name === '$Recycle.Bin' || d.name === 'System Volume Information' || d.name === 'Recovery') {
      continue;
    }
    entries.push({ name: d.name, path: path.join(resolved, d.name) });
  }

  entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

  const parentDir = path.dirname(resolved);
  const parent = parentDir !== resolved ? parentDir : process.platform === 'win32' ? '' : null;

  return { current: resolved, parent, entries };
}

function openNativeWindowsFolderPicker(initialDir: string): Promise<{ cancelled: boolean; path?: string }> {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') {
      reject(new Error('Native folder picker is only available on Windows'));
      return;
    }
    const escaped = initialDir.replace(/'/g, "''");
    const psScript = `
Add-Type -AssemblyName System.Windows.Forms
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.Description = 'Выберите рабочую папку для MCP Studio'
$dlg.SelectedPath = '${escaped}'
$dlg.ShowNewFolderButton = $true
$top = New-Object System.Windows.Forms.Form
$top.TopMost = $true
$result = $dlg.ShowDialog($top)
$top.Dispose()
if ($result -eq [System.Windows.Forms.DialogResult]::OK) {
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  Write-Output $dlg.SelectedPath
}
`;
    const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', psScript], {
      windowsHide: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      resolve({ cancelled: true });
    }, 120_000);

    child.stdout.on('data', (chunk) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk) => (stderr += chunk.toString('utf8')));
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', () => {
      clearTimeout(timer);
      const selected = stdout.trim();
      if (!selected) {
        if (stderr.trim()) console.warn('[MCP PICKER]', stderr.trim().slice(0, 200));
        resolve({ cancelled: true });
      } else {
        resolve({ cancelled: false, path: selected });
      }
    });
  });
}

export function mountDashboardApi(
  app: Express,
  runtime: RuntimeManager,
  oauthCfg: OAuthConfig,
  keyManager: KeyManager,
  projectDir: string,
  tunnelManager: TunnelManager
): void {
  const sessionStore = new UiSessionStore(path.join(projectDir, 'data'));

  // CORS middleware for Tauri v2 desktop WebView2 and local dev
  app.use('/api', (req, res, next) => {
    const origin = String(req.headers.origin || '');
    if (origin && isAllowedApiOrigin(origin, req)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  const isRequestAuthenticated = (req: Request): { ok: boolean; viaCookie: boolean } => {
    const auth = String(req.headers.authorization || '').trim();
    if (auth.toLowerCase().startsWith('bearer ')) {
      const token = auth.slice(7).trim();
      if (keyManager.verify(token, 'admin').ok) {
        return { ok: true, viaCookie: false };
      }
    }
    const apiKeyHeader = req.headers['x-api-key'];
    if (typeof apiKeyHeader === 'string' && keyManager.verify(apiKeyHeader.trim(), 'admin').ok) {
      return { ok: true, viaCookie: false };
    }
    const cookies = parseCookies(req);
    if (cookies[UI_COOKIE_NAME] && sessionStore.isValid(cookies[UI_COOKIE_NAME])) {
      return { ok: true, viaCookie: true };
    }
    return { ok: false, viaCookie: false };
  };

  const requireUiAuth = (req: Request, res: Response, next: NextFunction): void => {
    const auth = isRequestAuthenticated(req);
    if (!auth.ok) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const origin = String(req.headers.origin || '');
    if (auth.viaCookie && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !isAllowedApiOrigin(origin, req)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
    next();
  };

  // --- Auth & Pairing ---
  app.post('/api/auth/login', (req, res) => {
    const apiKey = String(req.body?.apiKey || '').trim();
    if (!apiKey || !keyManager.verify(apiKey, 'admin').ok) {
      // Allow master fallback explicitly if needed
      if (!timingSafeEqualStr(apiKey, oauthCfg.apiKey)) {
        res.status(401).json({ error: 'Неверный ключ (требуется admin scope)' });
        return;
      }
    }
    const token = sessionStore.create();
    const parts = [
      `${UI_COOKIE_NAME}=${encodeURIComponent(token)}`,
      'HttpOnly',
      'SameSite=Lax',
      'Path=/',
      `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
    ];
    if (isHttpsRequest(req)) parts.push('Secure');
    res.setHeader('Set-Cookie', parts.join('; '));
    res.json({ authenticated: true });
  });

  app.post('/api/auth/logout', (req, res) => {
    const cookies = parseCookies(req);
    if (cookies[UI_COOKIE_NAME]) sessionStore.revoke(cookies[UI_COOKIE_NAME]);
    res.setHeader('Set-Cookie', `${UI_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
    res.json({ authenticated: false });
  });

  app.get('/api/auth/me', (req, res) => {
    res.json({ authenticated: isRequestAuthenticated(req).ok });
  });

  // Public rate-limited 6-digit phone pairing exchange
  app.post('/api/auth/pair', (req, res) => {
    try {
      const code = String(req.body?.code || '');
      const deviceName = typeof req.body?.deviceName === 'string' ? req.body.deviceName : undefined;
      const ip = String(req.ip || req.socket.remoteAddress || 'unknown');
      const result = keyManager.redeemPairCode(code, ip, deviceName);
      res.setHeader('Cache-Control', 'no-store');
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // --- Control Center State & Live SSE ---
  app.get('/api/state', requireUiAuth, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(runtime.getSnapshot());
  });

  app.get('/api/events', requireUiAuth, (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    runtime.addSseClient(res);
    try {
      res.write(`event: tunnel\ndata: ${JSON.stringify(tunnelManager.getStatus())}\n\n`);
    } catch {
      // ignore closed socket
    }
    req.on('close', () => {
      res.end();
    });
  });

  app.post('/api/mode', requireUiAuth, (req, res) => {
    try {
      const mode = runtime.setMode(String(req.body?.mode || ''));
      res.json({ ok: true, mode });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/root', requireUiAuth, (req, res) => {
    try {
      const newRoot = runtime.setAllowedRoot(String(req.body?.path || ''));
      res.json({ ok: true, allowedRoot: newRoot });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/browse', requireUiAuth, (req, res) => {
    try {
      const target = typeof req.query.path === 'string' ? req.query.path : '';
      res.json(browseDirectories(target));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/pick-folder-native', requireUiAuth, async (req, res) => {
    try {
      const result = await openNativeWindowsFolderPicker(runtime.getAllowedRoot());
      if (!result.cancelled && result.path && req.body?.apply !== false) {
        const applied = runtime.setAllowedRoot(result.path);
        res.json({ cancelled: false, path: applied, applied: true });
        return;
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/approvals/:id/decide', requireUiAuth, (req, res) => {
    const id = String(req.params.id || '');
    const approved = req.body?.approved === true;
    const rememberForSession = req.body?.rememberForSession === true;
    const found = runtime.decideApproval(id, approved, rememberForSession);
    if (!found) {
      res.status(404).json({ error: 'Запрос уже обработан или истёк' });
      return;
    }
    res.json({ ok: true, id, approved, rememberForSession });
  });

  app.post('/api/approvals/reset-session', requireUiAuth, (_req, res) => {
    runtime.resetSessionApprovals();
    res.json({ ok: true });
  });

  app.get('/api/prompt-config', requireUiAuth, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ promptConfig: runtime.getPromptConfig() });
  });

  app.post('/api/prompt-config', requireUiAuth, (req, res) => {
    try {
      const updated = runtime.setPromptConfig(req.body || {});
      res.json({ ok: true, promptConfig: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/prompt-config/reset', requireUiAuth, (_req, res) => {
    const updated = runtime.resetPromptConfig();
    res.json({ ok: true, promptConfig: updated });
  });

  app.post('/api/activity/clear', requireUiAuth, (_req, res) => {
    runtime.clearStats();
    res.json({ ok: true });
  });

  app.get('/api/tunnel/status', requireUiAuth, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ tunnel: tunnelManager.getStatus() });
  });

  app.post('/api/tunnel/config', requireUiAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const updated = await tunnelManager.updateConfig(req.body || {});
      if (req.body?.startNow === true) {
        const started = await tunnelManager.start();
        res.json({ ok: true, tunnel: started });
        return;
      }
      res.json({ ok: true, tunnel: updated });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : String(err),
        tunnel: tunnelManager.getStatus(),
      });
    }
  });

  app.post('/api/tunnel/tailscale/setup', requireUiAuth, async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const result = await tunnelManager.autoSetupTailscale();
      res.json(result);
    } catch (err) {
      res.status(500).json({
        ok: false,
        step: 'error',
        error: err instanceof Error ? err.message : String(err),
        tunnel: tunnelManager.getStatus(),
      });
    }
  });

  app.post('/api/tunnel/start', requireUiAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const override = typeof req.body?.provider === 'string' ? req.body.provider : undefined;
      const tunnel = await tunnelManager.start(override as Parameters<typeof tunnelManager.start>[0]);
      res.json({ ok: true, tunnel });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : String(err),
        tunnel: tunnelManager.getStatus(),
      });
    }
  });

  app.post('/api/tunnel/stop', requireUiAuth, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const tunnel = tunnelManager.stop();
    res.json({ ok: true, tunnel });
  });

  app.get('/api/remote-info', requireUiAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const publicBaseUrl = getRequestBaseUrl(req, oauthCfg.publicBaseUrl);
    const mode = runtime.getMode();
    const allowedRoot = runtime.getAllowedRoot();
    const policy = buildPermissionPolicy(mode);
    const modeUrls = {
      default: `${publicBaseUrl}/mcp/default`,
      auto: `${publicBaseUrl}/mcp/auto`,
      turbo: `${publicBaseUrl}/mcp/turbo`,
    };
    const geminiPrompt = buildGeminiPrompt(runtime, publicBaseUrl, mode);

    res.json({
      publicBaseUrl,
      dynamicUrl: `${publicBaseUrl}/mcp`,
      modeUrls,
      oauthClientId: oauthCfg.clientId,
      oauthClientSecret: oauthCfg.clientSecret,
      mode,
      allowedRoot,
      permissions: {
        read: policy.labels.read,
        edit: policy.labels.edit,
        commands: policy.labels.commands,
      },
      promptConfig: runtime.getPromptConfig(),
      geminiPrompt,
      tunnel: tunnelManager.getStatus(),
    });
  });

  // --- MCP Key Management API ---
  app.get('/api/keys', requireUiAuth, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ keys: keyManager.listKeys() });
  });

  app.post('/api/keys', requireUiAuth, (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const created = keyManager.createKey({
        name: req.body?.name,
        scopes: req.body?.scopes,
        expiresInDays: req.body?.expiresInDays,
      });
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/keys/:id/rotate', requireUiAuth, (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const rotated = keyManager.rotateKey(String(req.params.id || ''));
      res.json(rotated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/keys/:id', requireUiAuth, (req, res) => {
    try {
      const revoked = keyManager.revokeKey(String(req.params.id || ''));
      res.json({ ok: true, key: revoked });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/keys/pair-code', requireUiAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const pair = keyManager.createPairCode(req.body?.name);
    res.json(pair);
  });
}
