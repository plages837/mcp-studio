import { type ChildProcess, execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export type TunnelState = 'stopped' | 'downloading' | 'starting' | 'online' | 'error';

export type TunnelProvider = 'quick' | 'tailscale' | 'cloudflare-token' | 'custom';

export interface TunnelConfigFile {
  provider: TunnelProvider;
  customPublicUrl?: string;
  cloudflareToken?: string;
  cloudflarePublicUrl?: string;
  tailscalePublicUrl?: string;
  autoStart: boolean;
}

export interface TunnelPublicConfig {
  provider: TunnelProvider;
  customPublicUrl: string;
  cloudflarePublicUrl: string;
  hasCloudflareToken: boolean;
  tailscalePublicUrl: string;
  autoStart: boolean;
}

export interface TunnelStatus {
  state: TunnelState;
  provider: TunnelProvider;
  publicUrl: string | null;
  permanent: boolean;
  startedAt: string | null;
  error: string | null;
  message: string | null;
  actionUrl: string | null;
  actionLabel: string | null;
  binaryReady: boolean;
  tailscaleInstalled: boolean;
  config: TunnelPublicConfig;
}

export interface TunnelConfigPatch {
  provider?: unknown;
  customPublicUrl?: unknown;
  cloudflareToken?: unknown;
  cloudflarePublicUrl?: unknown;
  autoStart?: unknown;
}

export interface TunnelManagerOptions {
  projectDir: string;
  localPort: number;
  customPublicUrl?: string;
  autoStart: boolean;
  onPublicUrlChange: (url: string | undefined) => void;
  onStatusChange: (status: TunnelStatus) => void;
}

const TRYCLOUDFLARE_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
const TAILSCALE_ACTION_URL_RE = /https:\/\/login\.tailscale\.com\/[^\s"'<>]+/i;
const CF_TOKEN_RE = /^[A-Za-z0-9+/_=-]{40,}$/;
const MIN_BINARY_BYTES = 5 * 1024 * 1024;
const START_TIMEOUT_MS = 35_000;
const VALID_PROVIDERS = new Set<TunnelProvider>(['quick', 'tailscale', 'cloudflare-token', 'custom']);

export function extractCloudflareToken(raw: string): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  if (CF_TOKEN_RE.test(trimmed)) return trimmed;
  const tokenFlagMatch = trimmed.match(/--token(?:=|\s+)["']?([A-Za-z0-9+/_=-]{40,})["']?/);
  if (tokenFlagMatch) return tokenFlagMatch[1];
  const installMatch = trimmed.match(/service\s+install\s+["']?([A-Za-z0-9+/_=-]{40,})["']?/i);
  if (installMatch) return installMatch[1];
  const anyPart = trimmed
    .split(/\s+/)
    .map((p) => p.replace(/^["']|["']$/g, ''))
    .find((p) => CF_TOKEN_RE.test(p));
  return anyPart || null;
}

function getBinaryFilename(): string {
  return process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
}

function getDownloadUrl(): string | null {
  const { platform, arch } = { platform: process.platform, arch: process.arch };
  if (platform === 'win32') {
    return arch === 'arm64'
      ? 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-386.exe'
      : 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe';
  }
  if (platform === 'linux') {
    if (arch === 'arm64') {
      return 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64';
    }
    if (arch === 'x64') {
      return 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64';
    }
  }
  return null;
}

function verifyBinaryMagic(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (stat.size < MIN_BINARY_BYTES) return false;
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(4);
      fs.readSync(fd, buf, 0, 4, 0);
      if (process.platform === 'win32') {
        return buf[0] === 0x4d && buf[1] === 0x5a; // MZ
      }
      if (process.platform === 'linux') {
        return buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46; // ELF
      }
      return true;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

export function normalizeCustomPublicUrl(raw: string | undefined): string | undefined {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return undefined;
  if (trimmed.toLowerCase().includes('example.com')) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    return trimmed;
  } catch {
    return undefined;
  }
}

function runExecFile(
  file: string,
  args: string[],
  timeoutMs = 20_000
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const exitCode = err && typeof (err as { code?: unknown }).code === 'number'
          ? (err as { code: number }).code
          : err
            ? 1
            : 0;
        resolve({
          code: exitCode,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
        });
      }
    );
  });
}

export class TunnelManager {
  private readonly projectDir: string;
  private readonly localPort: number;
  private readonly configPath: string;
  private readonly onPublicUrlChange: (url: string | undefined) => void;
  private readonly onStatusChange: (status: TunnelStatus) => void;

  private config: TunnelConfigFile;
  private child: ChildProcess | null = null;
  private startingPromise: Promise<TunnelStatus> | null = null;
  private tailscalePollTimer: NodeJS.Timeout | null = null;
  private intentionalStop = false;
  private state: TunnelState = 'stopped';
  private publicUrl: string | null = null;
  private startedAt: string | null = null;
  private error: string | null = null;
  private message: string | null = null;
  private actionUrl: string | null = null;
  private actionLabel: string | null = null;
  private cachedBinaryPath: string | null = null;
  private cachedTailscalePath: string | null = null;

  constructor(options: TunnelManagerOptions) {
    this.projectDir = options.projectDir;
    this.localPort = options.localPort;
    this.configPath = path.join(options.projectDir, 'data', 'tunnel-config.json');
    this.onPublicUrlChange = options.onPublicUrlChange;
    this.onStatusChange = options.onStatusChange;

    this.config = this.loadConfig(options.customPublicUrl, options.autoStart);
    this.cachedBinaryPath = this.findExistingBinary();
    this.cachedTailscalePath = this.findTailscaleExe();

    if (this.config.provider === 'custom' && this.config.customPublicUrl) {
      this.state = 'online';
      this.publicUrl = this.config.customPublicUrl;
      this.startedAt = new Date().toISOString();
      this.message = 'Постоянная своя ссылка активна';
      this.onPublicUrlChange(this.config.customPublicUrl);
    } else if (this.config.provider === 'tailscale') {
      this.publicUrl = this.config.tailscalePublicUrl || null;
      this.message = 'Постоянная ссылка через Tailscale Funnel';
    } else if (this.config.provider === 'cloudflare-token') {
      this.publicUrl = this.config.cloudflarePublicUrl || null;
      this.message = this.config.cloudflareToken
        ? 'Постоянный туннель Cloudflare готов'
        : 'Укажите токен и домен Cloudflare';
    } else {
      this.message = this.config.autoStart ? 'Готов к автозапуску туннеля' : 'Порт закрыт';
    }

    this.registerExitHooks();
  }

  private loadConfig(envCustomUrl: string | undefined, envAutoStart: boolean): TunnelConfigFile {
    const normalizedEnvUrl = normalizeCustomPublicUrl(envCustomUrl);
    if (fs.existsSync(this.configPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8')) as Partial<TunnelConfigFile>;
        const provider: TunnelProvider =
          parsed.provider && VALID_PROVIDERS.has(parsed.provider)
            ? parsed.provider
            : normalizedEnvUrl
              ? 'custom'
              : 'quick';
        return {
          provider,
          customPublicUrl: normalizeCustomPublicUrl(parsed.customPublicUrl) || normalizedEnvUrl,
          cloudflareToken: typeof parsed.cloudflareToken === 'string' && CF_TOKEN_RE.test(parsed.cloudflareToken.trim())
            ? parsed.cloudflareToken.trim()
            : undefined,
          cloudflarePublicUrl: normalizeCustomPublicUrl(parsed.cloudflarePublicUrl),
          tailscalePublicUrl: normalizeCustomPublicUrl(parsed.tailscalePublicUrl),
          autoStart: typeof parsed.autoStart === 'boolean' ? parsed.autoStart : envAutoStart,
        };
      } catch {
        // fall through to defaults
      }
    }
    if (normalizedEnvUrl) {
      return {
        provider: 'custom',
        customPublicUrl: normalizedEnvUrl,
        autoStart: true,
      };
    }
    return {
      provider: 'quick',
      autoStart: envAutoStart,
    };
  }

  private saveConfig(): void {
    try {
      fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
      const tmp = `${this.configPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.config, null, 2), 'utf8');
      fs.renameSync(tmp, this.configPath);
    } catch (err) {
      console.warn('[MCP TUNNEL] Failed to save tunnel-config.json:', err instanceof Error ? err.message : String(err));
    }
  }

  shouldAutoStart(): boolean {
    if (!this.config.autoStart) return false;
    if (this.config.provider === 'custom') return false;
    if (this.config.provider === 'cloudflare-token') {
      return Boolean(this.config.cloudflareToken && this.config.cloudflarePublicUrl);
    }
    return true;
  }

  getActiveProvider(): TunnelProvider {
    return this.config.provider;
  }

  private registerExitHooks(): void {
    const cleanup = () => {
      this.stopTailscalePoll();
      if (this.child && !this.child.killed) {
        this.intentionalStop = true;
        try {
          this.child.kill();
        } catch {
          // ignore
        }
        this.child = null;
      }
    };
    process.once('exit', cleanup);
    process.once('SIGINT', () => {
      cleanup();
      process.exit(0);
    });
    process.once('SIGTERM', () => {
      cleanup();
      process.exit(0);
    });
  }

  private findExistingBinary(): string | null {
    const binName = getBinaryFilename();
    const candidates = [
      path.join(this.projectDir, 'data', 'bin', binName),
      path.join(this.projectDir, 'bin', binName),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && verifyBinaryMagic(candidate)) {
        return candidate;
      }
    }
    try {
      execFileSync('cloudflared', ['--version'], {
        stdio: 'ignore',
        timeout: 4000,
        windowsHide: true,
      });
      return 'cloudflared';
    } catch {
      return null;
    }
  }

  private findTailscaleExe(): string | null {
    try {
      execFileSync('tailscale', ['version'], {
        stdio: 'ignore',
        timeout: 3000,
        windowsHide: true,
      });
      return 'tailscale';
    } catch {
      // check common install paths
    }
    const candidates =
      process.platform === 'win32'
        ? [
            'C:\\Program Files\\Tailscale\\tailscale.exe',
            'C:\\Program Files (x86)\\Tailscale\\tailscale.exe',
          ]
        : process.platform === 'darwin'
          ? ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale']
          : ['/usr/bin/tailscale', '/usr/local/bin/tailscale'];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return null;
  }

  getPublicConfig(): TunnelPublicConfig {
    return {
      provider: this.config.provider,
      customPublicUrl: this.config.customPublicUrl || '',
      cloudflarePublicUrl: this.config.cloudflarePublicUrl || '',
      hasCloudflareToken: Boolean(this.config.cloudflareToken),
      tailscalePublicUrl: this.config.tailscalePublicUrl || '',
      autoStart: this.config.autoStart,
    };
  }

  getStatus(): TunnelStatus {
    const provider = this.config.provider;
    return {
      state: this.state,
      provider,
      publicUrl: this.publicUrl,
      permanent: provider !== 'quick',
      startedAt: this.startedAt,
      error: this.error,
      message: this.message,
      actionUrl: this.actionUrl,
      actionLabel: this.actionLabel,
      binaryReady: Boolean(this.cachedBinaryPath || this.findExistingBinary()),
      tailscaleInstalled: Boolean(this.cachedTailscalePath || this.findTailscaleExe()),
      config: this.getPublicConfig(),
    };
  }

  private emitStatus(): void {
    this.onStatusChange(this.getStatus());
  }

  private killChildOnly(): void {
    if (this.child) {
      this.intentionalStop = true;
      try {
        this.child.kill();
      } catch {
        // ignore
      }
      this.child = null;
    }
  }

  async updateConfig(patch: TunnelConfigPatch): Promise<TunnelStatus> {
    const next: TunnelConfigFile = { ...this.config };
    const prevProvider = this.config.provider;

    if (patch.provider !== undefined) {
      const p = String(patch.provider) as TunnelProvider;
      if (!VALID_PROVIDERS.has(p)) {
        throw new Error('Неизвестный режим ссылки. Ожидается: tailscale, cloudflare-token, custom или quick.');
      }
      next.provider = p;
    }

    if (patch.customPublicUrl !== undefined) {
      const raw = String(patch.customPublicUrl || '').trim();
      if (!raw) {
        next.customPublicUrl = undefined;
      } else {
        const norm = normalizeCustomPublicUrl(raw);
        if (!norm) {
          throw new Error('Укажите корректный URL (например, https://mcp.yourdomain.com)');
        }
        next.customPublicUrl = norm;
      }
    }

    if (patch.cloudflarePublicUrl !== undefined) {
      const raw = String(patch.cloudflarePublicUrl || '').trim();
      if (!raw) {
        next.cloudflarePublicUrl = undefined;
      } else {
        const norm = normalizeCustomPublicUrl(raw);
        if (!norm || !norm.startsWith('https://')) {
          throw new Error('Укажите постоянный HTTPS-домен Cloudflare (например, https://mcp.yourdomain.com)');
        }
        next.cloudflarePublicUrl = norm;
      }
    }

    if (patch.cloudflareToken !== undefined) {
      const raw = String(patch.cloudflareToken || '').trim();
      if (!raw) {
        if (patch.cloudflareToken === null) next.cloudflareToken = undefined;
      } else {
        const extracted = extractCloudflareToken(raw);
        if (!extracted) {
          throw new Error('Неверный формат токена Cloudflare Tunnel (можно вставить сам токен или всю команду cloudflared)');
        }
        next.cloudflareToken = extracted;
      }
    }

    if (patch.autoStart !== undefined) {
      next.autoStart = Boolean(patch.autoStart);
    }

    const providerChanged = prevProvider !== next.provider;
    if (providerChanged) {
      this.stopTailscalePoll();
      this.killChildOnly();
      if (prevProvider === 'tailscale') {
        void this.disableTailscaleFunnel();
      }
      this.error = null;
      this.actionUrl = null;
      this.actionLabel = null;
      this.startedAt = null;
    }

    this.config = next;
    this.saveConfig();

    if (this.config.provider === 'custom') {
      if (this.config.customPublicUrl) {
        this.state = 'online';
        this.publicUrl = this.config.customPublicUrl;
        this.startedAt = new Date().toISOString();
        this.error = null;
        this.message = 'Постоянная своя ссылка активна';
        this.onPublicUrlChange(this.config.customPublicUrl);
      } else {
        this.state = 'stopped';
        this.publicUrl = null;
        this.message = 'Укажите постоянный HTTPS-адрес (VPS / ngrok / домен)';
        this.onPublicUrlChange(undefined);
      }
    } else if (providerChanged) {
      this.state = 'stopped';
      this.publicUrl =
        this.config.provider === 'tailscale'
          ? this.config.tailscalePublicUrl || null
          : this.config.provider === 'cloudflare-token'
            ? this.config.cloudflarePublicUrl || null
            : null;
      this.message =
        this.config.provider === 'tailscale'
          ? 'Нажмите «Включить», чтобы получить постоянный адрес *.ts.net'
          : this.config.provider === 'cloudflare-token'
            ? 'Укажите домен + токен и нажмите «Подключить»'
            : 'Нажмите «Открыть порт» для временной ссылки';
      this.onPublicUrlChange(undefined);
    }

    this.emitStatus();
    return this.getStatus();
  }

  private async findOrDownloadCloudflared(): Promise<string> {
    const existing = this.cachedBinaryPath || this.findExistingBinary();
    if (existing) {
      this.cachedBinaryPath = existing;
      return existing;
    }

    const downloadUrl = getDownloadUrl();
    if (!downloadUrl) {
      throw new Error(
        process.platform === 'darwin'
          ? 'Установите cloudflared вручную: brew install cloudflared'
          : `Автозагрузка cloudflared не поддерживается для ${process.platform}/${process.arch}`
      );
    }

    const binDir = path.join(this.projectDir, 'data', 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const targetPath = path.join(binDir, getBinaryFilename());
    const tmpPath = `${targetPath}.tmp`;

    this.state = 'downloading';
    this.error = null;
    this.actionUrl = null;
    this.actionLabel = null;
    this.message = 'Загружаем cloudflared (один раз)…';
    this.emitStatus();
    console.log(`[MCP TUNNEL] Downloading cloudflared from ${downloadUrl}`);

    const res = await fetch(downloadUrl, {
      redirect: 'follow',
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok || !res.body) {
      throw new Error(`Не удалось скачать cloudflared (HTTP ${res.status})`);
    }

    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      const out = fs.createWriteStream(tmpPath);
      const readable = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream);
      await pipeline(readable, out);

      if (!verifyBinaryMagic(tmpPath)) {
        throw new Error('Скачанный файл cloudflared повреждён или имеет неверный формат');
      }
      if (process.platform !== 'win32') {
        fs.chmodSync(tmpPath, 0o755);
      }
      fs.renameSync(tmpPath, targetPath);
      this.cachedBinaryPath = targetPath;
      console.log(`[MCP TUNNEL] cloudflared saved to ${targetPath}`);
      return targetPath;
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
      throw err;
    }
  }

  private stopTailscalePoll(): void {
    if (this.tailscalePollTimer) {
      clearInterval(this.tailscalePollTimer);
      this.tailscalePollTimer = null;
    }
  }

  private scheduleTailscaleAutoResume(mode: 'login' | 'enable-funnel'): void {
    this.stopTailscalePoll();
    const deadline = Date.now() + 180_000;
    let busy = false;
    this.tailscalePollTimer = setInterval(async () => {
      if (busy) return;
      if (Date.now() > deadline || this.config.provider !== 'tailscale' || this.state === 'online') {
        this.stopTailscalePoll();
        return;
      }
      busy = true;
      try {
        const exe = this.findTailscaleExe();
        if (!exe) return;
        const st = await runExecFile(exe, ['status', '--json'], 8_000);
        let running = false;
        let dns = '';
        try {
          const parsed = JSON.parse(st.stdout || '{}') as { BackendState?: string; Self?: { DNSName?: string } };
          running = parsed.BackendState === 'Running';
          dns = String(parsed.Self?.DNSName || '').replace(/\.+$/, '');
        } catch {
          return;
        }
        if (!running || !dns) return;
        if (mode === 'login' || mode === 'enable-funnel') {
          let funnelRes = await runExecFile(exe, ['funnel', '--bg', '--yes', `http://127.0.0.1:${this.localPort}`], 15_000);
          let combined = `${funnelRes.stdout}\n${funnelRes.stderr}`.trim();
          if (funnelRes.code !== 0 && /unknown flag|flag provided/i.test(combined)) {
            funnelRes = await runExecFile(exe, ['funnel', '--bg', String(this.localPort)], 15_000);
            combined = `${funnelRes.stdout}\n${funnelRes.stderr}`.trim();
          }
          if (funnelRes.code === 0) {
            this.stopTailscalePoll();
            const permanentUrl = `https://${dns}`;
            this.config.tailscalePublicUrl = permanentUrl;
            this.config.autoStart = true;
            this.saveConfig();
            this.state = 'online';
            this.publicUrl = permanentUrl;
            this.startedAt = new Date().toISOString();
            this.error = null;
            this.actionUrl = null;
            this.actionLabel = null;
            this.message = `Постоянная ссылка активна · ${dns}`;
            this.onPublicUrlChange(permanentUrl);
            this.emitStatus();
            console.log(`[MCP TUNNEL] Tailscale auto-setup completed: ${permanentUrl}`);
          } else {
            const enableMatch = combined.match(TAILSCALE_ACTION_URL_RE);
            if (enableMatch && this.actionUrl !== enableMatch[0]) {
              this.actionUrl = enableMatch[0];
              this.actionLabel = 'Включить Funnel (1 клик)';
              this.message = 'Вход выполнен! Осталось один раз нажать «Enable Funnel» в браузере…';
              this.error = null;
              this.emitStatus();
            }
          }
        }
      } finally {
        busy = false;
      }
    }, 4_000);
  }

  private async triggerTailscaleLogin(exe: string): Promise<string | null> {
    return new Promise((resolve) => {
      let settled = false;
      const done = (url: string | null) => {
        if (settled) return;
        settled = true;
        resolve(url);
      };
      let proc: ChildProcess;
      try {
        proc = spawn(exe, ['login'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch {
        done(null);
        return;
      }
      const timer = setTimeout(() => {
        try { proc.kill(); } catch {}
        done(null);
      }, 9_000);
      const onData = (chunk: Buffer) => {
        const m = chunk.toString('utf8').match(TAILSCALE_ACTION_URL_RE);
        if (m) {
          clearTimeout(timer);
          done(m[0]);
        }
      };
      proc.stdout?.on('data', onData);
      proc.stderr?.on('data', onData);
      proc.on('error', () => { clearTimeout(timer); done(null); });
      proc.on('close', () => { clearTimeout(timer); done(null); });
    });
  }

  async autoSetupTailscale(): Promise<{ ok: boolean; step: string; tunnel: TunnelStatus }> {
    this.stopTailscalePoll();
    if (this.config.provider !== 'tailscale') {
      await this.updateConfig({ provider: 'tailscale', autoStart: true });
    }

    let exe = this.findTailscaleExe();
    if (!exe && process.platform === 'win32') {
      this.state = 'downloading';
      this.error = null;
      this.actionUrl = null;
      this.actionLabel = null;
      this.message = 'Устанавливаем Tailscale через winget (1–2 мин)…';
      this.emitStatus();
      console.log('[MCP TUNNEL] Installing Tailscale via winget...');

      const wingetRes = await runExecFile(
        'winget',
        [
          'install',
          '-e',
          '--id',
          'Tailscale.Tailscale',
          '--accept-package-agreements',
          '--accept-source-agreements',
          '--silent',
        ],
        180_000
      );
      console.log(`[MCP TUNNEL] winget exit=${wingetRes.code}`);
      exe = this.findTailscaleExe();
    }

    this.cachedTailscalePath = exe;
    if (!exe) {
      const msg = 'Не удалось установить Tailscale автоматически. Скачайте официальный установщик (1 минута) и нажмите «Настроить автоматически» снова.';
      this.state = 'error';
      this.error = msg;
      this.message = 'Установите Tailscale (бесплатно)';
      this.actionUrl = 'https://tailscale.com/download/windows';
      this.actionLabel = 'Скачать Tailscale';
      this.emitStatus();
      return { ok: false, step: 'install', tunnel: this.getStatus() };
    }

    this.state = 'starting';
    this.error = null;
    this.message = 'Проверяем вход в Tailscale…';
    this.emitStatus();

    const statusRes = await runExecFile(exe, ['status', '--json'], 10_000);
    let backendState = '';
    let authUrl = '';
    let dnsName = '';
    try {
      const parsed = JSON.parse(statusRes.stdout || '{}') as {
        BackendState?: string;
        AuthURL?: string;
        Self?: { DNSName?: string };
      };
      backendState = String(parsed.BackendState || '');
      authUrl = String(parsed.AuthURL || '');
      dnsName = String(parsed.Self?.DNSName || '').replace(/\.+$/, '');
    } catch {
      // ignore
    }

    if (backendState !== 'Running' || !dnsName) {
      if (!authUrl) {
        authUrl = (await this.triggerTailscaleLogin(exe)) || 'https://login.tailscale.com/';
      }
      this.state = 'starting';
      this.error = null;
      this.actionUrl = authUrl;
      this.actionLabel = 'Войти в Tailscale';
      this.message = 'Войдите в Tailscale в браузере — настройка продолжится сама…';
      this.emitStatus();
      this.scheduleTailscaleAutoResume('login');
      return { ok: true, step: 'login', tunnel: this.getStatus() };
    }

    try {
      const status = await this.startTailscale();
      return { ok: true, step: 'online', tunnel: status };
    } catch {
      const cur = this.getStatus();
      if (cur.actionUrl && cur.actionUrl.startsWith('https://login.tailscale.com/')) {
        this.state = 'starting';
        this.error = null;
        this.message = 'Нажмите «Enable» на открывшейся странице Tailscale — ссылка подключится сама…';
        this.emitStatus();
        this.scheduleTailscaleAutoResume('enable-funnel');
        return { ok: true, step: 'enable-funnel', tunnel: this.getStatus() };
      }
      return { ok: false, step: 'error', tunnel: cur };
    }
  }

  private async disableTailscaleFunnel(): Promise<void> {
    const exe = this.cachedTailscalePath || this.findTailscaleExe();
    if (!exe) return;
    await runExecFile(exe, ['funnel', '--https=443', 'off'], 10_000);
  }

  private async startTailscale(): Promise<TunnelStatus> {
    this.error = null;
    this.actionUrl = null;
    this.actionLabel = null;
    this.state = 'starting';
    this.message = 'Проверяем Tailscale…';
    this.emitStatus();

    const exe = this.findTailscaleExe();
    this.cachedTailscalePath = exe;
    if (!exe) {
      const msg = 'Tailscale не установлен. Установите его один раз (бесплатно) — и ссылка больше никогда не изменится.';
      this.state = 'error';
      this.error = msg;
      this.message = msg;
      this.actionUrl = 'https://tailscale.com/download';
      this.actionLabel = 'Скачать Tailscale';
      this.emitStatus();
      throw new Error(msg);
    }

    const statusRes = await runExecFile(exe, ['status', '--json'], 10_000);
    let dnsName = '';
    let authUrl = '';
    let backendState = '';
    try {
      const parsed = JSON.parse(statusRes.stdout || '{}') as {
        BackendState?: string;
        AuthURL?: string;
        Self?: { DNSName?: string };
      };
      backendState = String(parsed.BackendState || '');
      authUrl = String(parsed.AuthURL || '');
      dnsName = String(parsed.Self?.DNSName || '').replace(/\.+$/, '');
    } catch {
      // ignore parse error
    }

    if (backendState !== 'Running' || !dnsName) {
      const msg = authUrl
        ? 'Войдите в аккаунт Tailscale по ссылке ниже, затем нажмите «Открыть порт».'
        : 'Запустите Tailscale и войдите в аккаунт (бесплатный тариф), затем нажмите «Открыть порт».';
      this.state = 'error';
      this.error = msg;
      this.message = msg;
      this.actionUrl = authUrl || 'https://login.tailscale.com/';
      this.actionLabel = authUrl ? 'Войти в Tailscale' : 'Открыть Tailscale';
      this.emitStatus();
      throw new Error(msg);
    }

    const permanentUrl = `https://${dnsName}`;
    this.message = `Включаем постоянный HTTPS для ${dnsName}…`;
    this.emitStatus();

    let funnelRes = await runExecFile(
      exe,
      ['funnel', '--bg', '--yes', `http://127.0.0.1:${this.localPort}`],
      20_000
    );
    let combined = `${funnelRes.stdout}\n${funnelRes.stderr}`.trim();
    if (funnelRes.code !== 0 && /unknown flag|flag provided/i.test(combined)) {
      funnelRes = await runExecFile(exe, ['funnel', '--bg', String(this.localPort)], 20_000);
      combined = `${funnelRes.stdout}\n${funnelRes.stderr}`.trim();
    }

    if (funnelRes.code !== 0) {
      const enableMatch = combined.match(TAILSCALE_ACTION_URL_RE);
      if (enableMatch) {
        const msg = 'Один раз разрешите Funnel в панели Tailscale по кнопке ниже, затем нажмите «Открыть порт».';
        this.state = 'error';
        this.error = msg;
        this.message = msg;
        this.actionUrl = enableMatch[0];
        this.actionLabel = 'Включить Funnel в Tailscale';
        this.emitStatus();
        throw new Error(msg);
      }
      const msg = combined ? `Ошибка Tailscale Funnel: ${combined.slice(0, 220)}` : 'Не удалось включить Tailscale Funnel';
      this.state = 'error';
      this.error = msg;
      this.message = msg;
      this.emitStatus();
      throw new Error(msg);
    }

    this.config.tailscalePublicUrl = permanentUrl;
    this.saveConfig();
    this.state = 'online';
    this.publicUrl = permanentUrl;
    this.startedAt = new Date().toISOString();
    this.error = null;
    this.actionUrl = null;
    this.actionLabel = null;
    this.message = `Постоянная ссылка активна · ${dnsName}`;
    this.onPublicUrlChange(permanentUrl);
    this.emitStatus();
    console.log(`[MCP TUNNEL] Tailscale Funnel online (permanent): ${permanentUrl}`);
    console.log(`[MCP TUNNEL] Gemini URL (Turbo): ${permanentUrl}/mcp/turbo`);
    return this.getStatus();
  }

  private async startCloudflareNamed(): Promise<TunnelStatus> {
    const token = this.config.cloudflareToken;
    const publicUrl = this.config.cloudflarePublicUrl;
    if (!token || !publicUrl) {
      const msg = 'Введите постоянный HTTPS-домен и токен Cloudflare Tunnel, затем сохраните.';
      this.state = 'error';
      this.error = msg;
      this.message = msg;
      this.actionUrl = 'https://one.dash.cloudflare.com/';
      this.actionLabel = 'Открыть Cloudflare Zero Trust';
      this.emitStatus();
      throw new Error(msg);
    }

    const binary = await this.findOrDownloadCloudflared();
    this.state = 'starting';
    this.publicUrl = publicUrl;
    this.startedAt = null;
    this.error = null;
    this.actionUrl = null;
    this.actionLabel = null;
    this.message = `Подключаем постоянный домен ${new URL(publicUrl).host}…`;
    this.emitStatus();
    console.log(`[MCP TUNNEL] Starting Cloudflare Named Tunnel for ${publicUrl}`);

    return new Promise<TunnelStatus>((resolve, reject) => {
      let settled = false;
      let lastLogLine = '';

      const child = spawn(
        binary,
        ['tunnel', '--no-autoupdate', 'run', '--protocol', 'http2', '--token', token],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
      );
      this.child = child;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.killChildOnly();
        const msg = 'Таймаут подключения Cloudflare Named Tunnel (35с). Проверьте токен и интернет.';
        this.state = 'error';
        this.error = msg;
        this.message = msg;
        this.onPublicUrlChange(undefined);
        this.emitStatus();
        reject(new Error(msg));
      }, START_TIMEOUT_MS);

      const handleChunk = (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        if (lines.length) {
          lastLogLine = lines[lines.length - 1].slice(0, 200);
        }
        if (/Registered tunnel connection/i.test(text) && !settled) {
          settled = true;
          clearTimeout(timer);
          this.state = 'online';
          this.publicUrl = publicUrl;
          this.startedAt = new Date().toISOString();
          this.error = null;
          this.message = `Постоянная ссылка активна · ${new URL(publicUrl).host}`;
          this.onPublicUrlChange(publicUrl);
          this.emitStatus();
          console.log(`[MCP TUNNEL] Cloudflare Named Tunnel online (permanent): ${publicUrl}`);
          resolve(this.getStatus());
        }
      };

      child.stdout?.on('data', handleChunk);
      child.stderr?.on('data', handleChunk);

      child.on('error', (err) => {
        clearTimeout(timer);
        if (this.child === child) this.child = null;
        if (!settled) {
          settled = true;
          const msg = `Ошибка запуска cloudflared: ${err.message}`;
          this.state = 'error';
          this.error = msg;
          this.message = msg;
          this.onPublicUrlChange(undefined);
          this.emitStatus();
          reject(new Error(msg));
        }
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        if (this.child === child) this.child = null;
        if (this.intentionalStop) {
          this.intentionalStop = false;
          return;
        }
        const safeLine = lastLogLine.replace(token, '[HIDDEN]');
        const msg = safeLine
          ? `Cloudflare Tunnel остановился (код ${code ?? '?'}): ${safeLine}`
          : `Cloudflare Tunnel остановился (код ${code ?? '?'})`;
        this.state = 'error';
        this.error = msg;
        this.message = 'Связь с туннелем прервана — проверьте токен и нажмите «Открыть порт»';
        this.startedAt = null;
        this.onPublicUrlChange(undefined);
        this.emitStatus();
        if (!settled) {
          settled = true;
          reject(new Error(msg));
        }
      });
    });
  }

  private async startQuickTunnel(): Promise<TunnelStatus> {
    let binary: string;
    try {
      binary = await this.findOrDownloadCloudflared();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.state = 'error';
      this.error = msg;
      this.message = msg;
      this.emitStatus();
      throw new Error(msg);
    }

    this.state = 'starting';
    this.publicUrl = null;
    this.startedAt = null;
    this.error = null;
    this.actionUrl = null;
    this.actionLabel = null;
    this.message = 'Открываем временный HTTPS-порт…';
    this.emitStatus();

    const localTarget = `http://127.0.0.1:${this.localPort}`;
    console.log(`[MCP TUNNEL] Starting Cloudflare Quick Tunnel for ${localTarget}`);

    return new Promise<TunnelStatus>((resolve, reject) => {
      let settled = false;
      let lastLogLine = '';

      const child = spawn(binary, ['tunnel', '--url', localTarget, '--protocol', 'http2', '--no-autoupdate'], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      this.child = child;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.killChildOnly();
        const msg = 'Таймаут запуска Cloudflare Tunnel (35с). Проверьте доступ в интернет.';
        this.state = 'error';
        this.error = msg;
        this.message = msg;
        this.onPublicUrlChange(undefined);
        this.emitStatus();
        reject(new Error(msg));
      }, START_TIMEOUT_MS);

      const handleChunk = (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        if (lines.length) {
          lastLogLine = lines[lines.length - 1].slice(0, 200);
        }
        const match = text.match(TRYCLOUDFLARE_RE);
        if (match && !settled) {
          settled = true;
          clearTimeout(timer);
          const url = match[0].replace(/\/+$/, '');
          this.state = 'online';
          this.publicUrl = url;
          this.startedAt = new Date().toISOString();
          this.error = null;
          this.message = `Временная ссылка · ${new URL(url).host}`;
          this.onPublicUrlChange(url);
          this.emitStatus();
          console.log(`[MCP TUNNEL] Quick Tunnel online: ${url}`);
          resolve(this.getStatus());
        }
      };

      child.stdout?.on('data', handleChunk);
      child.stderr?.on('data', handleChunk);

      child.on('error', (err) => {
        clearTimeout(timer);
        if (this.child === child) this.child = null;
        if (!settled) {
          settled = true;
          const msg = `Ошибка запуска cloudflared: ${err.message}`;
          this.state = 'error';
          this.error = msg;
          this.message = msg;
          this.onPublicUrlChange(undefined);
          this.emitStatus();
          reject(new Error(msg));
        }
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        if (this.child === child) this.child = null;
        if (this.intentionalStop) {
          this.intentionalStop = false;
          return;
        }
        const isRateLimit = /status 429|10000.*Tunnelstore/i.test(lastLogLine);
        const msg = isRateLimit
          ? 'Лимит Cloudflare Quick Tunnel (429). Подождите 2–3 минуты или переключитесь на постоянную ссылку Tailscale Funnel.'
          : lastLogLine
            ? `Туннель остановился (код ${code ?? '?'}): ${lastLogLine}`
            : `Туннель остановился (код ${code ?? '?'})`;
        this.state = 'error';
        this.error = msg;
        this.message = isRateLimit ? 'Лимит Cloudflare (429) — выберите Tailscale Funnel' : 'Связь с туннелем прервана';
        this.publicUrl = null;
        this.startedAt = null;
        this.onPublicUrlChange(undefined);
        this.emitStatus();
        if (!settled) {
          settled = true;
          reject(new Error(msg));
        }
      });
    });
  }

  async start(overrideProvider?: TunnelProvider): Promise<TunnelStatus> {
    if (overrideProvider && overrideProvider !== this.config.provider) {
      await this.updateConfig({ provider: overrideProvider });
    }
    if (this.state === 'online' && this.publicUrl && (this.config.provider === 'custom' || this.config.provider === 'tailscale' || this.child)) {
      return this.getStatus();
    }
    if (this.startingPromise) {
      return this.startingPromise;
    }

    this.startingPromise = this.startInternal().finally(() => {
      this.startingPromise = null;
    });
    return this.startingPromise;
  }

  private async startInternal(): Promise<TunnelStatus> {
    this.intentionalStop = false;
    this.error = null;
    this.actionUrl = null;
    this.actionLabel = null;

    switch (this.config.provider) {
      case 'custom': {
        if (!this.config.customPublicUrl) {
          const msg = 'Введите свой постоянный HTTPS-адрес и нажмите «Сохранить».';
          this.state = 'error';
          this.error = msg;
          this.message = msg;
          this.emitStatus();
          throw new Error(msg);
        }
        this.state = 'online';
        this.publicUrl = this.config.customPublicUrl;
        this.startedAt = new Date().toISOString();
        this.message = 'Постоянная своя ссылка активна';
        this.onPublicUrlChange(this.config.customPublicUrl);
        this.emitStatus();
        return this.getStatus();
      }
      case 'tailscale':
        return this.startTailscale();
      case 'cloudflare-token':
        return this.startCloudflareNamed();
      case 'quick':
      default:
        return this.startQuickTunnel();
    }
  }

  stop(): TunnelStatus {
    const prev = this.config.provider;
    this.stopTailscalePoll();
    this.killChildOnly();
    if (prev === 'tailscale') {
      void this.disableTailscaleFunnel();
    }
    if (prev === 'custom' && this.config.customPublicUrl) {
      this.state = 'online';
      this.publicUrl = this.config.customPublicUrl;
      this.error = null;
      this.message = 'Постоянная своя ссылка активна';
      this.onPublicUrlChange(this.config.customPublicUrl);
    } else {
      this.state = 'stopped';
      this.publicUrl =
        prev === 'tailscale'
          ? this.config.tailscalePublicUrl || null
          : prev === 'cloudflare-token'
            ? this.config.cloudflarePublicUrl || null
            : null;
      this.startedAt = null;
      this.error = null;
      this.actionUrl = null;
      this.actionLabel = null;
      this.message = 'Порт закрыт';
      this.onPublicUrlChange(undefined);
    }
    this.emitStatus();
    console.log('[MCP TUNNEL] Stopped');
    return this.getStatus();
  }
}
