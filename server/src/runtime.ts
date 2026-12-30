import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Response } from 'express';
import type { DiffLine } from './diff.js';
import { getRealRoot, isReadOnlyCommand } from './security.js';

export type PermissionMode = 'default' | 'auto' | 'turbo';

export interface PromptConfig {
  summaryStyle: 'card' | 'compact';
  autoSummaryCard: boolean;
  includePermissions: boolean;
  language: 'ru' | 'en';
  systemPrefix: string;
  customRules: string;
}

export function defaultPromptConfig(): PromptConfig {
  return {
    summaryStyle: 'card',
    autoSummaryCard: true,
    includePermissions: true,
    language: 'ru',
    systemPrefix: 'Ты опытный инженер-разработчик, подключённый к локальному MCP-серверу local-files-mcp.',
    customRules: '',
  };
}

export interface ActivityEvent {
  id: string;
  timestamp: string;
  tool: string;
  status: 'ok' | 'error' | 'denied';
  durationMs: number;
  path?: string;
  command?: string;
  action?: 'created' | 'edited' | 'read' | 'list' | 'search' | 'command';
  linesAdded?: number;
  linesRemoved?: number;
  bytes?: number;
  diffPreview?: DiffLine[];
  note?: string;
}

export interface FileStats {
  path: string;
  edits: number;
  created: boolean;
  linesAdded: number;
  linesRemoved: number;
  lastEditedAt: string;
  lastDiff?: DiffLine[];
}

export interface PendingApproval {
  id: string;
  createdAt: string;
  expiresAt: string;
  tool: string;
  summary: string;
  path?: string;
  command?: string;
  estimatedAdded?: number;
  estimatedRemoved?: number;
}

export interface Totals {
  calls: number;
  filesEdited: number;
  linesAdded: number;
  linesRemoved: number;
}

interface PersistedState {
  mode: PermissionMode;
  allowedRoot: string;
  events: ActivityEvent[];
  fileStats: Record<string, FileStats>;
  totals: Totals;
  promptConfig: PromptConfig;
}

interface PendingInternal {
  info: PendingApproval;
  resolve: (approved: boolean) => void;
  timer: NodeJS.Timeout;
}

const MAX_EVENTS = 200;
const APPROVAL_TIMEOUT_MS = 90_000;
const VALID_MODES = new Set<PermissionMode>(['default', 'auto', 'turbo']);

function defaultState(initialRoot: string, initialMode: PermissionMode): PersistedState {
  return {
    mode: initialMode,
    allowedRoot: initialRoot,
    events: [],
    fileStats: {},
    totals: {
      calls: 0,
      filesEdited: 0,
      linesAdded: 0,
      linesRemoved: 0,
    },
    promptConfig: defaultPromptConfig(),
  };
}

function normalizePromptConfig(input: Partial<PromptConfig> | undefined, base: PromptConfig): PromptConfig {
  const src = input && typeof input === 'object' ? input : {};
  const summaryStyle = src.summaryStyle === 'compact' ? 'compact' : src.summaryStyle === 'card' ? 'card' : base.summaryStyle;
  const language = src.language === 'en' ? 'en' : src.language === 'ru' ? 'ru' : base.language;
  const autoSummaryCard = typeof src.autoSummaryCard === 'boolean' ? src.autoSummaryCard : base.autoSummaryCard;
  const includePermissions = typeof src.includePermissions === 'boolean' ? src.includePermissions : base.includePermissions;
  const systemPrefix = typeof src.systemPrefix === 'string'
    ? src.systemPrefix.trim().slice(0, 4000)
    : base.systemPrefix;
  const customRules = typeof src.customRules === 'string'
    ? src.customRules.trim().slice(0, 4000)
    : base.customRules;
  return {
    summaryStyle,
    autoSummaryCard,
    includePermissions,
    language,
    systemPrefix,
    customRules,
  };
}

export class RuntimeManager {
  private readonly dataDir: string;
  private readonly statePath: string;
  private readonly envPath: string;
  private state: PersistedState;
  private pending = new Map<string, PendingInternal>();
  private sessionApprovedTools = new Set<string>();
  private sseClients = new Set<Response>();
  private heartbeatTimer: NodeJS.Timeout;

  constructor(projectDir: string, envAllowedRoot: string, envMode?: string) {
    this.dataDir = path.join(projectDir, 'data');
    this.statePath = path.join(this.dataDir, 'state.json');
    this.envPath = path.join(projectDir, '.env');
    fs.mkdirSync(this.dataDir, { recursive: true });

    const fallbackMode: PermissionMode = VALID_MODES.has(envMode as PermissionMode)
      ? (envMode as PermissionMode)
      : 'auto';
    const fallbackRoot = getRealRoot(envAllowedRoot);
    this.state = this.loadState(fallbackRoot, fallbackMode);

    this.heartbeatTimer = setInterval(() => {
      for (const res of this.sseClients) {
        try {
          res.write(': ping\n\n');
        } catch {
          this.sseClients.delete(res);
        }
      }
    }, 25_000);
    this.heartbeatTimer.unref();
  }

  private loadState(fallbackRoot: string, fallbackMode: PermissionMode): PersistedState {
    try {
      if (!fs.existsSync(this.statePath)) {
        return defaultState(fallbackRoot, fallbackMode);
      }
      const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8')) as Partial<PersistedState>;
      const mode: PermissionMode = VALID_MODES.has(raw.mode as PermissionMode)
        ? (raw.mode as PermissionMode)
        : fallbackMode;
      let allowedRoot = fallbackRoot;
      if (typeof raw.allowedRoot === 'string' && raw.allowedRoot.trim()) {
        try {
          allowedRoot = getRealRoot(raw.allowedRoot);
        } catch {
          allowedRoot = fallbackRoot;
        }
      }
      const fileStats = raw.fileStats && typeof raw.fileStats === 'object' ? raw.fileStats : {};
      const events = Array.isArray(raw.events) ? raw.events.slice(-MAX_EVENTS) : [];
      const totals: Totals = {
        calls: Number(raw.totals?.calls || 0),
        filesEdited: Object.keys(fileStats).length,
        linesAdded: Number(raw.totals?.linesAdded || 0),
        linesRemoved: Number(raw.totals?.linesRemoved || 0),
      };
      const promptConfig = normalizePromptConfig(raw.promptConfig, defaultPromptConfig());
      return { mode, allowedRoot, events, fileStats, totals, promptConfig };
    } catch {
      return defaultState(fallbackRoot, fallbackMode);
    }
  }

  private saveState(): void {
    try {
      const tmp = `${this.statePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
      fs.renameSync(tmp, this.statePath);
    } catch (err) {
      console.error('[MCP STATE] Failed to save state:', err instanceof Error ? err.message : String(err));
    }
  }

  private persistEnvRoot(newRoot: string): void {
    try {
      if (!fs.existsSync(this.envPath)) return;
      const content = fs.readFileSync(this.envPath, 'utf8');
      const line = `ALLOWED_ROOT=${newRoot}`;
      const updated = /^ALLOWED_ROOT=.*$/m.test(content)
        ? content.replace(/^ALLOWED_ROOT=.*$/m, line)
        : content.replace(/\s*$/, `\n${line}\n`);
      fs.writeFileSync(this.envPath, updated, 'utf8');
    } catch (err) {
      console.error('[MCP STATE] Failed to update .env ALLOWED_ROOT:', err instanceof Error ? err.message : String(err));
    }
  }

  getMode(): PermissionMode {
    return this.state.mode;
  }

  getAllowedRoot(): string {
    return getRealRoot(this.state.allowedRoot);
  }

  getPromptConfig(): PromptConfig {
    return { ...this.state.promptConfig };
  }

  setPromptConfig(partial: Partial<PromptConfig>): PromptConfig {
    this.state.promptConfig = normalizePromptConfig(partial, this.state.promptConfig);
    this.saveState();
    this.broadcast('state', this.getSnapshot());
    console.log(
      `[MCP PROMPT] ${new Date().toISOString()} style=${this.state.promptConfig.summaryStyle} lang=${this.state.promptConfig.language} autoCard=${this.state.promptConfig.autoSummaryCard}`
    );
    return this.getPromptConfig();
  }

  resetPromptConfig(): PromptConfig {
    this.state.promptConfig = defaultPromptConfig();
    this.saveState();
    this.broadcast('state', this.getSnapshot());
    return this.getPromptConfig();
  }

  resetSessionApprovals(): void {
    this.sessionApprovedTools.clear();
    this.broadcast('state', this.getSnapshot());
  }

  setMode(mode: string): PermissionMode {
    if (!VALID_MODES.has(mode as PermissionMode)) {
      throw new Error('Invalid mode. Expected default, auto, or turbo');
    }
    this.state.mode = mode as PermissionMode;
    this.sessionApprovedTools.clear();
    this.saveState();
    this.broadcast('state', this.getSnapshot());
    console.log(`[MCP MODE] ${new Date().toISOString()} mode=${this.state.mode}`);
    return this.state.mode;
  }

  setAllowedRoot(newRoot: string): string {
    const verified = getRealRoot(newRoot);
    this.state.allowedRoot = verified;
    this.saveState();
    this.persistEnvRoot(verified);
    this.broadcast('state', this.getSnapshot());
    console.log(`[MCP ROOT] ${new Date().toISOString()} allowedRoot=${verified}`);
    return verified;
  }

  requiresApproval(tool: string, args: { command?: string } = {}, modeOverride?: PermissionMode): boolean {
    if (this.sessionApprovedTools.has(tool)) {
      return false;
    }
    const mode = modeOverride ?? this.state.mode;
    if (mode === 'turbo') {
      return false;
    }
    if (tool === 'list_files' || tool === 'read_file' || tool === 'search_text' || tool === 'get_edit_summary' || tool === 'get_permissions') {
      return false;
    }
    if (mode === 'auto') {
      if (tool === 'write_file' || tool === 'edit_file') {
        return false;
      }
      if (tool === 'run_command') {
        return !isReadOnlyCommand(args.command || '');
      }
      return true;
    }
    // default mode: ask before writes, edits, and commands
    return tool === 'write_file' || tool === 'edit_file' || tool === 'run_command';
  }

  requestApproval(req: {
    tool: string;
    summary: string;
    path?: string;
    command?: string;
    estimatedAdded?: number;
    estimatedRemoved?: number;
  }): Promise<boolean> {
    const id = crypto.randomBytes(8).toString('hex');
    const createdAt = new Date();
    const expiresAt = new Date(createdAt.getTime() + APPROVAL_TIMEOUT_MS);
    const info: PendingApproval = {
      id,
      createdAt: createdAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
      tool: req.tool,
      summary: req.summary,
      path: req.path,
      command: req.command,
      estimatedAdded: req.estimatedAdded,
      estimatedRemoved: req.estimatedRemoved,
    };

    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          this.broadcast('approval_resolved', { id, approved: false, reason: 'timeout' });
          resolve(false);
        }
      }, APPROVAL_TIMEOUT_MS);

      this.pending.set(id, { info, resolve, timer });
      this.broadcast('approval_requested', info);
      console.log(`[MCP APPROVAL] ${createdAt.toISOString()} requested id=${id} tool=${req.tool}`);
    });
  }

  decideApproval(id: string, approved: boolean, rememberForSession = false): boolean {
    const entry = this.pending.get(id);
    if (!entry) return false;
    clearTimeout(entry.timer);
    this.pending.delete(id);
    if (approved && rememberForSession) {
      this.sessionApprovedTools.add(entry.info.tool);
      console.log(`[MCP APPROVAL] ${new Date().toISOString()} remembered tool=${entry.info.tool} for session`);
    }
    this.broadcast('approval_resolved', { id, approved, rememberForSession, reason: 'user' });
    if (approved && rememberForSession) {
      this.broadcast('state', this.getSnapshot());
    }
    console.log(`[MCP APPROVAL] ${new Date().toISOString()} decided id=${id} approved=${approved} session=${rememberForSession}`);
    entry.resolve(approved);
    return true;
  }

  recordEvent(partial: Omit<ActivityEvent, 'id' | 'timestamp'>): ActivityEvent {
    const event: ActivityEvent = {
      id: crypto.randomBytes(6).toString('hex'),
      timestamp: new Date().toISOString(),
      ...partial,
    };

    this.state.events.push(event);
    if (this.state.events.length > MAX_EVENTS) {
      this.state.events.splice(0, this.state.events.length - MAX_EVENTS);
    }

    this.state.totals.calls += 1;

    if (
      event.status === 'ok' &&
      (event.tool === 'write_file' || event.tool === 'edit_file') &&
      event.path
    ) {
      const added = Number(event.linesAdded || 0);
      const removed = Number(event.linesRemoved || 0);
      this.state.totals.linesAdded += added;
      this.state.totals.linesRemoved += removed;

      const existing = this.state.fileStats[event.path];
      if (existing) {
        existing.edits += 1;
        existing.linesAdded += added;
        existing.linesRemoved += removed;
        existing.lastEditedAt = event.timestamp;
        if (event.diffPreview && event.diffPreview.length > 0) {
          existing.lastDiff = event.diffPreview;
        }
      } else {
        this.state.fileStats[event.path] = {
          path: event.path,
          edits: 1,
          created: event.action === 'created',
          linesAdded: added,
          linesRemoved: removed,
          lastEditedAt: event.timestamp,
          lastDiff: event.diffPreview,
        };
      }
      this.state.totals.filesEdited = Object.keys(this.state.fileStats).length;
    }

    this.saveState();
    this.broadcast('activity', {
      event,
      totals: this.state.totals,
      fileStats: this.getSortedFileStats(),
    });
    return event;
  }

  clearStats(): void {
    this.state.events = [];
    this.state.fileStats = {};
    this.sessionApprovedTools.clear();
    this.state.totals = {
      calls: 0,
      filesEdited: 0,
      linesAdded: 0,
      linesRemoved: 0,
    };
    this.saveState();
    this.broadcast('state', this.getSnapshot());
  }

  private getSortedFileStats(): FileStats[] {
    return Object.values(this.state.fileStats).sort((a, b) =>
      b.lastEditedAt.localeCompare(a.lastEditedAt)
    );
  }

  getQuickFolders(): Array<{ label: string; path: string }> {
    const home = os.homedir();
    const candidates = [
      { label: 'Workspace', path: process.cwd() },
      { label: 'Desktop', path: path.join(home, 'Desktop') },
      { label: 'Documents', path: path.join(home, 'Documents') },
    ];
    return candidates.filter((c) => {
      try {
        return fs.existsSync(c.path) && fs.statSync(c.path).isDirectory();
      } catch {
        return false;
      }
    });
  }

  getSnapshot() {
    return {
      mode: this.state.mode,
      allowedRoot: this.state.allowedRoot,
      totals: this.state.totals,
      fileStats: this.getSortedFileStats(),
      recentEvents: [...this.state.events].reverse().slice(0, 80),
      pendingApprovals: Array.from(this.pending.values()).map((p) => p.info),
      quickFolders: this.getQuickFolders(),
      promptConfig: this.getPromptConfig(),
      sessionApprovedTools: Array.from(this.sessionApprovedTools),
    };
  }

  addSseClient(res: Response): void {
    this.sseClients.add(res);
    this.sendToClient(res, 'state', this.getSnapshot());
    res.on('close', () => {
      this.sseClients.delete(res);
    });
  }

  private sendToClient(res: Response, event: string, data: unknown): void {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      this.sseClients.delete(res);
    }
  }

  broadcast(event: string, data: unknown): void {
    for (const res of this.sseClients) {
      this.sendToClient(res, event, data);
    }
  }
}
