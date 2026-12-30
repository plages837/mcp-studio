import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { timingSafeEqualStr } from './security.js';

export type KeyScope = 'mcp' | 'admin';

export interface StoredKeyRecord {
  id: string;
  name: string;
  prefix: string;
  hash: string;
  scopes: KeyScope[];
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  useCount: number;
  revokedAt: string | null;
}

export interface KeyMetadata {
  id: string;
  name: string;
  prefix: string;
  scopes: KeyScope[];
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  useCount: number;
  revokedAt: string | null;
  builtin: boolean;
  status: 'active' | 'expired' | 'revoked';
}

interface PairCodeRecord {
  hash: string;
  name: string;
  expiresAt: number;
}

interface PairRateEntry {
  failures: number;
  resetAt: number;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function generateSecret(): { secret: string; prefix: string; hash: string } {
  const secret = `mcp_live_${crypto.randomBytes(24).toString('base64url')}`;
  return {
    secret,
    prefix: `${secret.slice(0, 15)}…`,
    hash: sha256Hex(secret),
  };
}

function computeStatus(rec: { revokedAt: string | null; expiresAt: string | null }): 'active' | 'expired' | 'revoked' {
  if (rec.revokedAt) return 'revoked';
  if (rec.expiresAt && Date.parse(rec.expiresAt) <= Date.now()) return 'expired';
  return 'active';
}

function normalizeScopes(raw: unknown): KeyScope[] {
  if (!Array.isArray(raw)) return ['mcp'];
  const out = new Set<KeyScope>();
  for (const s of raw) {
    if (s === 'mcp' || s === 'admin') out.add(s);
  }
  if (out.size === 0) out.add('mcp');
  return Array.from(out);
}

export class KeyManager {
  private readonly filePath: string;
  private keys: StoredKeyRecord[] = [];
  private pairCodes = new Map<string, PairCodeRecord>();
  private pairRate = new Map<string, PairRateEntry>();
  private saveTimer: NodeJS.Timeout | null = null;
  private masterLastUsedAt: string | null = null;
  private masterUseCount = 0;

  constructor(persistDir: string, private readonly masterKey: string) {
    fs.mkdirSync(persistDir, { recursive: true });
    this.filePath = path.join(persistDir, 'keys.json');
    this.load();
  }

  private load(): void {
    if (!fs.existsSync(this.filePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      if (Array.isArray(parsed)) {
        this.keys = parsed;
      }
    } catch {
      this.keys = [];
    }
  }

  private saveNow(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    try {
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.keys, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch (err) {
      console.error('[MCP KEYS] Save error:', err instanceof Error ? err.message : String(err));
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 1500);
    this.saveTimer.unref();
  }

  verify(token: string, requiredScope: KeyScope): { ok: boolean; keyId?: string; keyName?: string } {
    if (!token || typeof token !== 'string') return { ok: false };

    if (timingSafeEqualStr(token, this.masterKey)) {
      this.masterLastUsedAt = new Date().toISOString();
      this.masterUseCount += 1;
      return { ok: true, keyId: 'master', keyName: 'Master (.env)' };
    }

    const digest = sha256Hex(token);
    const rec = this.keys.find((k) => timingSafeEqualStr(k.hash, digest));
    if (!rec) return { ok: false };
    if (computeStatus(rec) !== 'active') return { ok: false };
    if (!rec.scopes.includes(requiredScope)) return { ok: false };

    rec.lastUsedAt = new Date().toISOString();
    rec.useCount += 1;
    this.scheduleSave();
    return { ok: true, keyId: rec.id, keyName: rec.name };
  }

  private toMetadata(rec: StoredKeyRecord): KeyMetadata {
    return {
      id: rec.id,
      name: rec.name,
      prefix: rec.prefix,
      scopes: rec.scopes,
      createdAt: rec.createdAt,
      expiresAt: rec.expiresAt,
      lastUsedAt: rec.lastUsedAt,
      useCount: rec.useCount,
      revokedAt: rec.revokedAt,
      builtin: false,
      status: computeStatus(rec),
    };
  }

  listKeys(): KeyMetadata[] {
    const masterMeta: KeyMetadata = {
      id: 'master',
      name: 'Master (.env)',
      prefix: 'env-master',
      scopes: ['mcp', 'admin'],
      createdAt: '2026-12-30T00:00:00.000Z',
      expiresAt: null,
      lastUsedAt: this.masterLastUsedAt,
      useCount: this.masterUseCount,
      revokedAt: null,
      builtin: true,
      status: 'active',
    };
    return [masterMeta, ...this.keys.map((k) => this.toMetadata(k))];
  }

  createKey(input: { name?: string; scopes?: unknown; expiresInDays?: unknown }): {
    key: KeyMetadata;
    secret: string;
  } {
    const name = String(input.name || 'New MCP Key').trim().slice(0, 64) || 'New MCP Key';
    const scopes = normalizeScopes(input.scopes);
    let expiresAt: string | null = null;
    if (input.expiresInDays !== null && input.expiresInDays !== undefined && input.expiresInDays !== '') {
      const days = Number(input.expiresInDays);
      if (Number.isFinite(days) && days > 0) {
        expiresAt = new Date(Date.now() + Math.min(days, 3650) * 86_400_000).toISOString();
      }
    }

    const generated = generateSecret();
    const rec: StoredKeyRecord = {
      id: crypto.randomBytes(8).toString('hex'),
      name,
      prefix: generated.prefix,
      hash: generated.hash,
      scopes,
      createdAt: new Date().toISOString(),
      expiresAt,
      lastUsedAt: null,
      useCount: 0,
      revokedAt: null,
    };

    this.keys.unshift(rec);
    this.saveNow();
    console.log(`[MCP KEYS] ${new Date().toISOString()} created id=${rec.id} scopes=${scopes.join(',')}`);
    return { key: this.toMetadata(rec), secret: generated.secret };
  }

  rotateKey(id: string): { key: KeyMetadata; secret: string } {
    if (id === 'master') {
      throw new Error('Встроенный Master-ключ меняется в файле .env');
    }
    const rec = this.keys.find((k) => k.id === id);
    if (!rec) {
      throw new Error('Ключ не найден');
    }
    const generated = generateSecret();
    rec.prefix = generated.prefix;
    rec.hash = generated.hash;
    rec.revokedAt = null;
    rec.lastUsedAt = null;
    this.saveNow();
    console.log(`[MCP KEYS] ${new Date().toISOString()} rotated id=${rec.id}`);
    return { key: this.toMetadata(rec), secret: generated.secret };
  }

  revokeKey(id: string): KeyMetadata {
    if (id === 'master') {
      throw new Error('Встроенный Master-ключ нельзя отозвать');
    }
    const rec = this.keys.find((k) => k.id === id);
    if (!rec) {
      throw new Error('Ключ не найден');
    }
    rec.revokedAt = new Date().toISOString();
    this.saveNow();
    console.log(`[MCP KEYS] ${new Date().toISOString()} revoked id=${rec.id}`);
    return this.toMetadata(rec);
  }

  private cleanupPairCodes(): void {
    const now = Date.now();
    for (const [k, v] of this.pairCodes) {
      if (v.expiresAt <= now) this.pairCodes.delete(k);
    }
    for (const [ip, r] of this.pairRate) {
      if (r.resetAt <= now) this.pairRate.delete(ip);
    }
  }

  createPairCode(name?: string): { code: string; expiresAt: string } {
    this.cleanupPairCodes();
    const code = String(crypto.randomInt(100000, 1000000));
    const hash = sha256Hex(code);
    const expiresAt = Date.now() + 5 * 60_000;
    this.pairCodes.set(hash, {
      hash,
      name: String(name || 'Android Phone').trim().slice(0, 64) || 'Android Phone',
      expiresAt,
    });
    console.log(`[MCP KEYS] ${new Date().toISOString()} pair_code_created ttl=300s`);
    return { code, expiresAt: new Date(expiresAt).toISOString() };
  }

  redeemPairCode(code: string, ip: string, deviceName?: string): { apiKey: string; key: KeyMetadata } {
    this.cleanupPairCodes();
    const now = Date.now();
    const rate = this.pairRate.get(ip) ?? { failures: 0, resetAt: now + 5 * 60_000 };
    if (rate.failures >= 5 && rate.resetAt > now) {
      throw new Error('Слишком много неверных попыток. Подождите 5 минут.');
    }

    const clean = String(code || '').replace(/\D/g, '');
    if (clean.length !== 6) {
      rate.failures += 1;
      this.pairRate.set(ip, rate);
      throw new Error('Код сопряжения должен состоять из 6 цифр');
    }

    const hash = sha256Hex(clean);
    const rec = this.pairCodes.get(hash);
    if (!rec || rec.expiresAt <= now) {
      rate.failures += 1;
      this.pairRate.set(ip, rate);
      throw new Error('Неверный или просроченный код сопряжения');
    }

    this.pairCodes.delete(hash);
    this.pairRate.delete(ip);

    const created = this.createKey({
      name: String(deviceName || rec.name || 'Android Phone').trim().slice(0, 64),
      scopes: ['mcp', 'admin'],
    });
    console.log(`[MCP KEYS] ${new Date().toISOString()} pair_code_redeemed keyId=${created.key.id}`);
    return { apiKey: created.secret, key: created.key };
  }
}
