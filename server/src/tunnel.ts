import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export type TunnelState = 'stopped' | 'downloading' | 'starting' | 'online' | 'error';

export type TunnelProvider = 'cloudflare' | 'custom';

export interface TunnelStatus {
  state: TunnelState;
  provider: TunnelProvider;
  publicUrl: string | null;
  startedAt: string | null;
  error: string | null;
  message: string | null;
  binaryReady: boolean;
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
const MIN_BINARY_BYTES = 5 * 1024 * 1024;
const START_TIMEOUT_MS = 35_000;

function getBinaryFilename(): string {
  return process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
}

function getDownloadUrl(): string | null {
  const { platform, arch } = process.platform === 'win32'
    ? { platform: 'win32', arch: process.arch }
    : { platform: process.platform, arch: process.arch };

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

export class TunnelManager {
  private readonly projectDir: string;
  private readonly localPort: number;
  private readonly customPublicUrl?: string;
  private readonly onPublicUrlChange: (url: string | undefined) => void;
  private readonly onStatusChange: (status: TunnelStatus) => void;

  private child: ChildProcess | null = null;
  private startingPromise: Promise<TunnelStatus> | null = null;
  private intentionalStop = false;
  private state: TunnelState;
  private provider: TunnelProvider;
  private publicUrl: string | null;
  private startedAt: string | null;
  private error: string | null = null;
  private message: string | null = null;
  private cachedBinaryPath: string | null = null;

  constructor(options: TunnelManagerOptions) {
    this.projectDir = options.projectDir;
    this.localPort = options.localPort;
    this.customPublicUrl = normalizeCustomPublicUrl(options.customPublicUrl);
    this.onPublicUrlChange = options.onPublicUrlChange;
    this.onStatusChange = options.onStatusChange;

    if (this.customPublicUrl) {
      this.state = 'online';
      this.provider = 'custom';
      this.publicUrl = this.customPublicUrl;
      this.startedAt = new Date().toISOString();
      this.message = 'Используется свой PUBLIC_BASE_URL';
    } else {
      this.state = 'stopped';
      this.provider = 'cloudflare';
      this.publicUrl = null;
      this.startedAt = null;
      this.message = options.autoStart ? 'Готов к автозапуску туннеля' : 'Порт закрыт';
    }

    this.cachedBinaryPath = this.findExistingBinary();
    this.registerExitHooks();
  }

  private registerExitHooks(): void {
    const cleanup = () => {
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

  getStatus(): TunnelStatus {
    return {
      state: this.state,
      provider: this.provider,
      publicUrl: this.publicUrl,
      startedAt: this.startedAt,
      error: this.error,
      message: this.message,
      binaryReady: Boolean(this.cachedBinaryPath || this.findExistingBinary()),
    };
  }

  private emitStatus(): void {
    this.onStatusChange(this.getStatus());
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
    this.provider = 'cloudflare';
    this.error = null;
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
      // Convert Web ReadableStream to Node Readable stream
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

  async start(): Promise<TunnelStatus> {
    if (this.child && this.state === 'online' && this.publicUrl) {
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

    let binary: string;
    try {
      binary = await this.findOrDownloadCloudflared();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.state = 'error';
      this.error = msg;
      this.message = msg;
      this.emitStatus();
      console.error(`[MCP TUNNEL] Binary error: ${msg}`);
      throw new Error(msg);
    }

    this.state = 'starting';
    this.provider = 'cloudflare';
    this.publicUrl = null;
    this.startedAt = null;
    this.message = 'Открываем публичный HTTPS-порт…';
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
        this.intentionalStop = true;
        try {
          child.kill();
        } catch {
          // ignore
        }
        this.child = null;
        const msg = 'Таймаут запуска Cloudflare Tunnel (35с). Проверьте доступ в интернет.';
        this.state = 'error';
        this.error = msg;
        this.message = msg;
        this.publicUrl = this.customPublicUrl || null;
        this.onPublicUrlChange(this.customPublicUrl);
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
          this.provider = 'cloudflare';
          this.publicUrl = url;
          this.startedAt = new Date().toISOString();
          this.error = null;
          this.message = `Порт открыт · ${new URL(url).host}`;
          this.onPublicUrlChange(url);
          this.emitStatus();
          console.log(`[MCP TUNNEL] Online: ${url}`);
          console.log(`[MCP TUNNEL] Gemini URL (Turbo): ${url}/mcp/turbo`);
          resolve(this.getStatus());
        }
      };

      child.stdout?.on('data', handleChunk);
      child.stderr?.on('data', handleChunk);

      child.on('error', (err) => {
        clearTimeout(timer);
        if (this.child === child) this.child = null;
        const msg = `Ошибка запуска cloudflared: ${err.message}`;
        if (!settled) {
          settled = true;
          this.state = 'error';
          this.error = msg;
          this.message = msg;
          this.publicUrl = this.customPublicUrl || null;
          this.onPublicUrlChange(this.customPublicUrl);
          this.emitStatus();
          reject(new Error(msg));
        }
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        if (this.child === child) this.child = null;
        const wasIntentional = this.intentionalStop;
        this.intentionalStop = false;

        if (wasIntentional) {
          return;
        }

        const isRateLimit = /status 429|10000.*Tunnelstore/i.test(lastLogLine);
        const msg = isRateLimit
          ? 'Слишком частые запуски Quick Tunnel (лимит Cloudflare 429). Подождите 2–3 минуты или укажите свой PUBLIC_BASE_URL.'
          : lastLogLine
            ? `Туннель остановился (код ${code ?? '?'}): ${lastLogLine}`
            : `Туннель остановился (код ${code ?? '?'})`;

        if (!settled) {
          settled = true;
          this.state = 'error';
          this.error = msg;
          this.message = msg;
          this.publicUrl = this.customPublicUrl || null;
          this.onPublicUrlChange(this.customPublicUrl);
          this.emitStatus();
          reject(new Error(msg));
        } else {
          this.state = 'error';
          this.error = msg;
          this.message = 'Связь с туннелем прервана — нажмите «Открыть порт»';
          this.publicUrl = this.customPublicUrl || null;
          this.startedAt = null;
          this.onPublicUrlChange(this.customPublicUrl);
          this.emitStatus();
          console.warn(`[MCP TUNNEL] Exited unexpectedly: ${msg}`);
        }
      });
    });
  }

  stop(): TunnelStatus {
    this.intentionalStop = true;
    if (this.child) {
      try {
        this.child.kill();
      } catch {
        // ignore
      }
      this.child = null;
    }
    if (this.customPublicUrl) {
      this.state = 'online';
      this.provider = 'custom';
      this.publicUrl = this.customPublicUrl;
      this.error = null;
      this.message = 'Используется свой PUBLIC_BASE_URL';
      this.onPublicUrlChange(this.customPublicUrl);
    } else {
      this.state = 'stopped';
      this.provider = 'cloudflare';
      this.publicUrl = null;
      this.startedAt = null;
      this.error = null;
      this.message = 'Порт закрыт';
      this.onPublicUrlChange(undefined);
    }
    this.emitStatus();
    console.log('[MCP TUNNEL] Stopped');
    return this.getStatus();
  }
}
