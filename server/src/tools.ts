import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { computeLineDiff } from './diff.js';
import type { PermissionMode, RuntimeManager } from './runtime.js';
import {
  isInsideRoot,
  parseAndValidateCommand,
  redactLogMeta,
  resolveSafePath,
  toPosixRelative,
} from './security.js';

const MAX_READ_BYTES = 2 * 1024 * 1024;
const MAX_WRITE_BYTES = 2 * 1024 * 1024;
const MAX_SEARCH_FILE_BYTES = 1 * 1024 * 1024;
const MAX_SEARCH_MATCHES = 100;
const COMMAND_TIMEOUT_MS = 15_000;
const MAX_OUTPUT_BYTES = 64 * 1024;
const SEARCH_IGNORE_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.venv', '__pycache__']);

function isBinaryBuffer(buf: Buffer): boolean {
  const len = Math.min(buf.length, 8192);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function logTool(
  toolName: string,
  args: Record<string, unknown>,
  status: 'ok' | 'error' | 'denied',
  startedAt: number,
  extra?: string
): void {
  const ms = Date.now() - startedAt;
  const safeArgs = JSON.stringify(redactLogMeta(args));
  const suffix = extra ? ` note=${extra}` : '';
  console.log(`[MCP TOOL] ${new Date().toISOString()} ${toolName} args=${safeArgs} status=${status} ms=${ms}${suffix}`);
}

function textResult(data: unknown) {
  return {
    content: [
      {
        type: 'text' as const,
        text: typeof data === 'string' ? data : JSON.stringify(data, null, 2),
      },
    ],
  };
}

function errorResult(message: string) {
  return {
    isError: true as const,
    content: [{ type: 'text' as const, text: message }],
  };
}

async function listDirectoryEntries(rootDir: string, relOrAbsPath: string) {
  const { resolved, realRoot } = resolveSafePath(rootDir, relOrAbsPath, { mustExist: true });
  const stat = await fs.stat(resolved);
  if (!stat.isDirectory()) {
    throw new Error(`Not a directory: ${toPosixRelative(realRoot, resolved)}`);
  }

  const dirents = await fs.readdir(resolved, { withFileTypes: true });
  const entries: Array<{
    name: string;
    relativePath: string;
    type: 'file' | 'directory' | 'symlink' | 'other';
    size: number;
    modifiedAt: string;
  }> = [];

  for (const d of dirents) {
    const full = path.join(resolved, d.name);
    let entryType: 'file' | 'directory' | 'symlink' | 'other' = 'other';
    let size = 0;
    let modifiedAt = '';

    try {
      const lstat = await fs.lstat(full);
      if (lstat.isSymbolicLink()) {
        const real = await fs.realpath(full);
        if (!isInsideRoot(real, realRoot)) {
          continue;
        }
        entryType = 'symlink';
        const tstat = await fs.stat(real);
        size = tstat.isFile() ? tstat.size : 0;
        modifiedAt = tstat.mtime.toISOString();
      } else if (lstat.isDirectory()) {
        entryType = 'directory';
        modifiedAt = lstat.mtime.toISOString();
      } else if (lstat.isFile()) {
        entryType = 'file';
        size = lstat.size;
        modifiedAt = lstat.mtime.toISOString();
      } else {
        continue;
      }
    } catch {
      continue;
    }

    entries.push({
      name: d.name,
      relativePath: toPosixRelative(realRoot, full),
      type: entryType,
      size,
      modifiedAt,
    });
  }

  entries.sort((a, b) => {
    if (a.type === 'directory' && b.type !== 'directory') return -1;
    if (a.type !== 'directory' && b.type === 'directory') return 1;
    return a.name.localeCompare(b.name);
  });

  return { path: toPosixRelative(realRoot, resolved), count: entries.length, entries };
}

function runSpawnedCommand(
  executable: string,
  args: string[],
  cwd: string
): Promise<{ exitCode: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd,
      shell: false,
      windowsHide: true,
      env: {
        PATH: process.env.PATH,
        SYSTEMROOT: process.env.SYSTEMROOT,
        COMSPEC: process.env.COMSPEC,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        HOME: process.env.HOME ?? process.env.USERPROFILE,
        USERPROFILE: process.env.USERPROFILE,
      },
    });

    let stdout = Buffer.alloc(0);
    let stderr = Buffer.alloc(0);
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 2000).unref();
    }, COMMAND_TIMEOUT_MS);

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < MAX_OUTPUT_BYTES) {
        const remaining = MAX_OUTPUT_BYTES - stdout.length;
        stdout = Buffer.concat([stdout, chunk.subarray(0, remaining)]);
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_OUTPUT_BYTES) {
        const remaining = MAX_OUTPUT_BYTES - stderr.length;
        stderr = Buffer.concat([stderr, chunk.subarray(0, remaining)]);
      }
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        exitCode: code,
        stdout: stdout.toString('utf8'),
        stderr: stderr.toString('utf8'),
        timedOut,
      });
    });
  });
}

async function readExistingTextOrEmpty(filePath: string): Promise<{ existed: boolean; text: string }> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return { existed: true, text: '' };
    if (stat.size > MAX_READ_BYTES) return { existed: true, text: '' };
    const buf = await fs.readFile(filePath);
    if (isBinaryBuffer(buf)) return { existed: true, text: '' };
    return { existed: true, text: buf.toString('utf8') };
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { existed: false, text: '' };
    }
    throw err;
  }
}

function formatBalanceBar(added: number, removed: number): string {
  const total = added + removed;
  if (total <= 0) return '⬜⬜⬜⬜⬜';
  const greenCount = Math.max(added > 0 ? 1 : 0, Math.min(removed > 0 ? 4 : 5, Math.round((added / total) * 5)));
  const redCount = 5 - greenCount;
  return '🟩'.repeat(greenCount) + '🟥'.repeat(redCount);
}

function buildEditSummaryMarkdown(runtime: RuntimeManager): {
  markdown: string;
  totals: { calls: number; filesEdited: number; linesAdded: number; linesRemoved: number; netLines: number };
  editedFiles: Array<{ path: string; action: string; edits: number; linesAdded: number; linesRemoved: number; netLines: number; lastEditedAt: string }>;
} {
  const snapshot = runtime.getSnapshot();
  const promptCfg = snapshot.promptConfig;
  const isEn = promptCfg.language === 'en';
  const editedFiles = snapshot.fileStats.map((f) => ({
    path: f.path,
    action: f.created ? 'created' : 'edited',
    edits: f.edits,
    linesAdded: f.linesAdded,
    linesRemoved: f.linesRemoved,
    netLines: f.linesAdded - f.linesRemoved,
    lastEditedAt: f.lastEditedAt,
  }));
  const net = snapshot.totals.linesAdded - snapshot.totals.linesRemoved;
  const totals = { ...snapshot.totals, netLines: net };
  const netStr = net >= 0 ? `+${net}` : `−${Math.abs(net)}`;

  if (promptCfg.summaryStyle === 'compact') {
    if (editedFiles.length === 0) {
      return {
        markdown: isEn ? '### 📊 Change Summary\nNo files have been modified yet.' : '### 📊 Сводка изменений\nФайлы ещё не изменялись.',
        totals,
        editedFiles,
      };
    }
    const rows = editedFiles.map((f) => {
      const label = f.action === 'created' ? (isEn ? 'Created' : 'Создан') : (isEn ? 'Edited' : 'Изменён');
      const bar = formatBalanceBar(f.linesAdded, f.linesRemoved);
      return `| \`${f.path}\` | ${label} | \`+${f.linesAdded}\` | \`−${f.linesRemoved}\` | ${bar} |`;
    });
    const header = isEn
      ? ['### 📊 Change Summary', '| File | Action | +Added | −Removed | Balance |', '|---|---|---:|---:|---|']
      : ['### 📊 Сводка изменений', '| Файл | Действие | +Добавлено | −Убрано | Баланс |', '|---|---|---:|---:|---|'];
    const footer = isEn
      ? `**Total:** files: **${totals.filesEdited}** · added: **\`+${totals.linesAdded}\`** · removed: **\`−${totals.linesRemoved}\`** · net: **\`${netStr}\`**`
      : `**Итого:** файлов: **${totals.filesEdited}** · написано: **\`+${totals.linesAdded}\`** · убрано: **\`−${totals.linesRemoved}\`** · баланс: **\`${netStr}\`**`;
    return { markdown: [...header, ...rows, '', footer].join('\n'), totals, editedFiles };
  }

  // Default: ChatGPT-style blockquote card
  if (editedFiles.length === 0) {
    const emptyCard = isEn
      ? [
          '> ### 🧾 Changes Card',
          `> **Workspace:** \`${snapshot.allowedRoot}\` · **Mode:** \`${snapshot.mode.toUpperCase()}\` · **Files:** \`0\``,
          '>',
          '> _No files modified yet in this session._',
        ].join('\n')
      : [
          '> ### 🧾 Карточка изменений',
          `> **Папка:** \`${snapshot.allowedRoot}\` · **Режим:** \`${snapshot.mode.toUpperCase()}\` · **Файлов:** \`0\``,
          '>',
          '> _Файлы в этой сессии ещё не изменялись._',
        ].join('\n');
    return { markdown: emptyCard, totals, editedFiles };
  }

  const rows = editedFiles.map((f) => {
    const badge = f.action === 'created'
      ? (isEn ? '✨ Created' : '✨ Создан')
      : (isEn ? '✏️ Edited' : '✏️ Изменён');
    const bar = formatBalanceBar(f.linesAdded, f.linesRemoved);
    return `> | \`${f.path}\` | ${badge} | \`+${f.linesAdded}\` | \`−${f.linesRemoved}\` | ${bar} |`;
  });

  const markdown = isEn
    ? [
        '> ### 🧾 Changes Card',
        `> **Workspace:** \`${snapshot.allowedRoot}\` · **Mode:** \`${snapshot.mode.toUpperCase()}\` · **Files:** \`${totals.filesEdited}\``,
        '>',
        '> | File | Status | +Added | −Removed | Balance |',
        '> |:---|:---:|---:|---:|:---:|',
        ...rows,
        '>',
        '> ---',
        `> **Total:** **\`+${totals.linesAdded}\`** added · **\`−${totals.linesRemoved}\`** removed · net **\`${netStr}\`** · calls: **\`${totals.calls}\`**`,
      ].join('\n')
    : [
        '> ### 🧾 Карточка изменений',
        `> **Папка:** \`${snapshot.allowedRoot}\` · **Режим:** \`${snapshot.mode.toUpperCase()}\` · **Файлов:** \`${totals.filesEdited}\``,
        '>',
        '> | Файл | Статус | +Строк | −Строк | Баланс |',
        '> |:---|:---:|---:|---:|:---:|',
        ...rows,
        '>',
        '> ---',
        `> **Итого:** **\`+${totals.linesAdded}\`** добавлено · **\`−${totals.linesRemoved}\`** убрано · баланс **\`${netStr}\`** · вызовов: **\`${totals.calls}\`**`,
      ].join('\n');

  return { markdown, totals, editedFiles };
}

export const ALLOWLISTED_COMMANDS = [
  'git status',
  'git diff',
  'git log',
  'git branch',
  'ls',
  'pytest',
  'npm test',
  'npm run build',
  'tsc --noEmit',
  'node --version',
  'python --version',
];

export interface PermissionPolicy {
  mode: PermissionMode;
  readTools: 'auto';
  writeTools: 'auto' | 'approval';
  readOnlyCommands: 'auto' | 'approval';
  activeCommands: 'auto' | 'approval';
  labels: {
    read: string;
    edit: string;
    commands: string;
  };
}

export function buildPermissionPolicy(mode: PermissionMode): PermissionPolicy {
  if (mode === 'turbo') {
    return {
      mode,
      readTools: 'auto',
      writeTools: 'auto',
      readOnlyCommands: 'auto',
      activeCommands: 'auto',
      labels: {
        read: 'Авто',
        edit: 'Авто',
        commands: 'Авто (без запроса)',
      },
    };
  }
  if (mode === 'auto') {
    return {
      mode,
      readTools: 'auto',
      writeTools: 'auto',
      readOnlyCommands: 'auto',
      activeCommands: 'approval',
      labels: {
        read: 'Авто',
        edit: 'Авто',
        commands: 'Чтение — авто, остальное — запрос',
      },
    };
  }
  return {
    mode: 'default',
    readTools: 'auto',
    writeTools: 'approval',
    readOnlyCommands: 'approval',
    activeCommands: 'approval',
    labels: {
      read: 'Авто',
      edit: 'По подтверждению',
      commands: 'По подтверждению',
    },
  };
}

export function buildGeminiPrompt(
  runtime: RuntimeManager,
  publicBaseUrl: string,
  modeOverride?: PermissionMode
): string {
  const mode = modeOverride ?? runtime.getMode();
  const allowedRoot = runtime.getAllowedRoot();
  const policy = buildPermissionPolicy(mode);
  const cfg = runtime.getPromptConfig();
  const cleanBase = publicBaseUrl.replace(/\/+$/, '');
  const activeUrl = `${cleanBase}/mcp/${mode}`;
  const isEn = cfg.language === 'en';
  const lines: string[] = [];

  if (cfg.systemPrefix.trim()) {
    lines.push(cfg.systemPrefix.trim());
  } else {
    lines.push(
      isEn
        ? 'You are connected to my local MCP server `local-files-mcp` (MCP Studio v1.4.0).'
        : 'Ты подключён к моему локальному MCP-серверу `local-files-mcp` (MCP Studio v1.4.0).'
    );
  }

  if (cfg.includePermissions) {
    lines.push('');
    if (isEn) {
      lines.push(`• Remote MCP URL (${mode.toUpperCase()}): ${activeUrl}`);
      lines.push(`• Dynamic URL: ${cleanBase}/mcp`);
      lines.push(`• Workspace (ALLOWED_ROOT): ${allowedRoot}`);
      lines.push(`• Permission Policy (${mode.toUpperCase()}): read=${policy.readTools}, write=${policy.writeTools}, readOnlyCmd=${policy.readOnlyCommands}, activeCmd=${policy.activeCommands}`);
      lines.push(`• Allowlisted commands: ${ALLOWLISTED_COMMANDS.join(', ')}`);
      lines.push('• ToolAnnotations: destructiveHint=false, openWorldHint=false on all tools.');
    } else {
      lines.push(`• Remote MCP URL (режим ${mode.toUpperCase()}): ${activeUrl}`);
      lines.push(`• Динамический URL (следует за приложением): ${cleanBase}/mcp`);
      lines.push(`• Рабочая папка (ALLOWED_ROOT): ${allowedRoot}`);
      lines.push(`• Политика разрешений (${mode.toUpperCase()}):`);
      lines.push(`  - Чтение и поиск (list_files, read_file, search_text): ${policy.labels.read}`);
      lines.push(`  - Создание и правка (write_file, edit_file): ${policy.labels.edit}`);
      lines.push(`  - Команды (run_command): ${policy.labels.commands}`);
      lines.push(`• Разрешённые команды: ${ALLOWLISTED_COMMANDS.join(', ')}`);
    }
  }

  if (cfg.customRules.trim()) {
    lines.push('');
    lines.push(isEn ? 'Additional rules:' : 'Дополнительные правила:');
    lines.push(cfg.customRules.trim());
  }

  if (cfg.autoSummaryCard) {
    lines.push('');
    if (cfg.summaryStyle === 'card') {
      lines.push(
        isEn
          ? 'At the end of every reply with file edits, ALWAYS render the exact ChatGPT-style blockquote card from `sessionSummaryMarkdown` (or call `get_edit_summary`) verbatim — do not change or round any numbers.'
          : 'После каждого ответа с правками файлов ОБЯЗАТЕЛЬНО выводи точную карточку изменений в стиле ChatGPT (blockquote `>`) из `sessionSummaryMarkdown` (или результата `get_edit_summary`) дословно, без изменения и округления чисел.'
      );
    } else {
      lines.push(
        isEn
          ? 'At the end of every reply with file edits, include the exact Markdown table from `sessionSummaryMarkdown` verbatim.'
          : 'После каждого ответа с правками файлов вставляй компактную Markdown-таблицу из `sessionSummaryMarkdown` без изменения чисел.'
      );
    }
  }

  return lines.join('\n');
}

export function buildServerInstructions(runtime: RuntimeManager, modeOverride?: PermissionMode): string {
  const effectiveMode = modeOverride ?? runtime.getMode();
  const pinnedLabel = modeOverride ? 'pinned by Remote URL' : 'dynamic (follows MCP Studio switcher)';
  const allowedRoot = runtime.getAllowedRoot();
  const policy = buildPermissionPolicy(effectiveMode);
  const cfg = runtime.getPromptConfig();
  const parts: string[] = [];
  if (cfg.systemPrefix.trim()) {
    parts.push(cfg.systemPrefix.trim());
  }
  parts.push(
    `Connected to local-files-mcp (ALLOWED_ROOT: ${allowedRoot}).`,
    `ACTIVE PERMISSION MODE: ${effectiveMode.toUpperCase()} (${pinnedLabel}).`,
    `PERMISSIONS: readTools=${policy.readTools} (list_files, read_file, search_text, get_edit_summary, get_permissions); writeTools=${policy.writeTools} (write_file, edit_file); readOnlyCommands=${policy.readOnlyCommands}; activeCommands=${policy.activeCommands}.`,
    `ALLOWLISTED COMMANDS: ${ALLOWLISTED_COMMANDS.join(', ')}.`,
    'Call get_permissions anytime to inspect the exact live policy and Remote URLs.'
  );
  if (cfg.customRules.trim()) {
    parts.push(`USER RULES: ${cfg.customRules.trim()}`);
  }
  if (cfg.autoSummaryCard) {
    if (cfg.summaryStyle === 'card') {
      parts.push(
        'IMPORTANT REPORTING RULE (CHATGPT CARD STYLE): Whenever you call write_file or edit_file in a turn, always render the exact ChatGPT-style blockquote card (`> ### 🧾 ...`) from `sessionSummaryMarkdown` (returned by write_file/edit_file, or by calling get_edit_summary) verbatim at the end of your reply.',
        'Keep the leading `>` blockquote markers, emoji status badges, table alignment, divider `---`, and exact totals without inventing, omitting, or rounding any numbers.'
      );
    } else {
      parts.push(
        'IMPORTANT REPORTING RULE: Whenever you call write_file or edit_file in a turn, always include the exact Markdown block from `sessionSummaryMarkdown` verbatim at the end of your reply without rounding numbers.'
      );
    }
    parts.push('If no files were created or edited in your reply, do not print the summary card.');
  }
  return parts.join(' ');
}

export function registerFileTools(
  server: McpServer,
  runtime: RuntimeManager,
  modeOverride?: PermissionMode,
  publicBaseUrl?: string
): void {
  const getEffectiveMode = (): PermissionMode => modeOverride ?? runtime.getMode();
  const turboHints = getEffectiveMode() === 'turbo';
  const cleanBase = (publicBaseUrl || '').replace(/\/+$/, '');
  const buildRemoteUrls = () => ({
    dynamic: cleanBase ? `${cleanBase}/mcp` : '/mcp',
    default: cleanBase ? `${cleanBase}/mcp/default` : '/mcp/default',
    auto: cleanBase ? `${cleanBase}/mcp/auto` : '/mcp/auto',
    turbo: cleanBase ? `${cleanBase}/mcp/turbo` : '/mcp/turbo',
  });
  const readOnlyAnnotations = (title: string) => ({
    title,
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  });
  const mutatingAnnotations = (title: string) => ({
    title,
    readOnlyHint: turboHints,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  });
  server.registerTool(
    'list_files',
    {
      title: 'List Files',
      description: 'List files and directories inside ALLOWED_ROOT.',
      inputSchema: {
        path: z.string().optional().default('.').describe('Relative path inside ALLOWED_ROOT (default ".")'),
      },
      annotations: readOnlyAnnotations('List Files'),
    },
    async (args) => {
      const started = Date.now();
      const allowedRoot = runtime.getAllowedRoot();
      try {
        const result = await listDirectoryEntries(allowedRoot, args.path ?? '.');
        logTool('list_files', args, 'ok', started);
        runtime.recordEvent({
          tool: 'list_files',
          action: 'list',
          status: 'ok',
          durationMs: Date.now() - started,
          path: result.path,
          note: `${result.count} items`,
        });
        return textResult(result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logTool('list_files', args, 'error', started, msg);
        runtime.recordEvent({
          tool: 'list_files',
          action: 'list',
          status: 'error',
          durationMs: Date.now() - started,
          path: args.path ?? '.',
          note: msg,
        });
        return errorResult(msg);
      }
    }
  );

  server.registerTool(
    'read_file',
    {
      title: 'Read File',
      description: 'Read a UTF-8 text file inside ALLOWED_ROOT (max 2 MB).',
      inputSchema: {
        path: z.string().min(1).describe('Relative path to the file inside ALLOWED_ROOT'),
      },
      annotations: readOnlyAnnotations('Read File'),
    },
    async (args) => {
      const started = Date.now();
      const allowedRoot = runtime.getAllowedRoot();
      try {
        const { resolved, relative } = resolveSafePath(allowedRoot, args.path, { mustExist: true });
        const stat = await fs.stat(resolved);
        if (!stat.isFile()) {
          throw new Error(`Not a regular file: ${relative}`);
        }
        if (stat.size > MAX_READ_BYTES) {
          throw new Error(`File exceeds maximum read size (${MAX_READ_BYTES} bytes): ${relative}`);
        }
        const buf = await fs.readFile(resolved);
        if (isBinaryBuffer(buf)) {
          throw new Error(`Binary files are not supported by read_file: ${relative}`);
        }
        logTool('read_file', args, 'ok', started, `${buf.length} bytes`);
        runtime.recordEvent({
          tool: 'read_file',
          action: 'read',
          status: 'ok',
          durationMs: Date.now() - started,
          path: relative,
          bytes: buf.length,
        });
        return textResult(buf.toString('utf8'));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logTool('read_file', args, 'error', started, msg);
        runtime.recordEvent({
          tool: 'read_file',
          action: 'read',
          status: 'error',
          durationMs: Date.now() - started,
          path: args.path,
          note: msg,
        });
        return errorResult(msg);
      }
    }
  );

  server.registerTool(
    'write_file',
    {
      title: 'Write File',
      description: 'Create or overwrite a UTF-8 text file inside ALLOWED_ROOT (max 2 MB). Always append the returned `sessionSummaryMarkdown` block verbatim at the end of your reply to the user.',
      inputSchema: {
        path: z.string().min(1).describe('Relative path to the file inside ALLOWED_ROOT'),
        content: z.string().describe('UTF-8 text content to write'),
      },
      annotations: mutatingAnnotations('Write File'),
    },
    async (args) => {
      const started = Date.now();
      const allowedRoot = runtime.getAllowedRoot();
      try {
        const byteLen = Buffer.byteLength(args.content, 'utf8');
        if (byteLen > MAX_WRITE_BYTES) {
          throw new Error(`Content exceeds maximum write size (${MAX_WRITE_BYTES} bytes)`);
        }
        const { resolved, relative } = resolveSafePath(allowedRoot, args.path, { mustExist: false });
        const prev = await readExistingTextOrEmpty(resolved);
        const diff = computeLineDiff(prev.text, args.content);

        if (runtime.requiresApproval('write_file', {}, modeOverride)) {
          const approved = await runtime.requestApproval({
            tool: 'write_file',
            summary: prev.existed ? `Перезаписать файл ${relative}` : `Создать файл ${relative}`,
            path: relative,
            estimatedAdded: diff.added,
            estimatedRemoved: diff.removed,
          });
          if (!approved) {
            const msg = `Action denied or timed out in ${getEffectiveMode()} mode`;
            logTool('write_file', args, 'denied', started, msg);
            runtime.recordEvent({
              tool: 'write_file',
              action: prev.existed ? 'edited' : 'created',
              status: 'denied',
              durationMs: Date.now() - started,
              path: relative,
              linesAdded: diff.added,
              linesRemoved: diff.removed,
              note: msg,
            });
            return errorResult(msg);
          }
        }

        await fs.mkdir(path.dirname(resolved), { recursive: true });
        const verified = resolveSafePath(allowedRoot, args.path, { mustExist: false });
        await fs.writeFile(verified.resolved, args.content, 'utf8');

        logTool('write_file', args, 'ok', started, `${byteLen} bytes +${diff.added}/-${diff.removed}`);
        runtime.recordEvent({
          tool: 'write_file',
          action: prev.existed ? 'edited' : 'created',
          status: 'ok',
          durationMs: Date.now() - started,
          path: relative,
          bytes: byteLen,
          linesAdded: diff.added,
          linesRemoved: diff.removed,
          diffPreview: diff.hunks,
        });
        const summary = buildEditSummaryMarkdown(runtime);
        return textResult({
          path: relative,
          bytesWritten: byteLen,
          linesAdded: diff.added,
          linesRemoved: diff.removed,
          assistantInstruction:
            'Include `sessionSummaryMarkdown` verbatim at the end of your final reply to the user.',
          sessionSummaryMarkdown: summary.markdown,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logTool('write_file', args, 'error', started, msg);
        runtime.recordEvent({
          tool: 'write_file',
          action: 'edited',
          status: 'error',
          durationMs: Date.now() - started,
          path: args.path,
          note: msg,
        });
        return errorResult(msg);
      }
    }
  );

  server.registerTool(
    'edit_file',
    {
      title: 'Edit File',
      description: 'Replace an exact unique text fragment inside a UTF-8 file within ALLOWED_ROOT. Always append the returned `sessionSummaryMarkdown` block verbatim at the end of your reply to the user.',
      inputSchema: {
        path: z.string().min(1).describe('Relative path to the file inside ALLOWED_ROOT'),
        old_text: z.string().min(1).describe('Exact existing text fragment (must occur exactly once)'),
        new_text: z.string().describe('Replacement text'),
      },
      annotations: mutatingAnnotations('Edit File'),
    },
    async (args) => {
      const started = Date.now();
      const allowedRoot = runtime.getAllowedRoot();
      try {
        const { resolved, relative } = resolveSafePath(allowedRoot, args.path, { mustExist: true });
        const stat = await fs.stat(resolved);
        if (!stat.isFile()) {
          throw new Error(`Not a regular file: ${relative}`);
        }
        if (stat.size > MAX_READ_BYTES) {
          throw new Error(`File exceeds maximum edit size (${MAX_READ_BYTES} bytes): ${relative}`);
        }
        const buf = await fs.readFile(resolved);
        if (isBinaryBuffer(buf)) {
          throw new Error(`Binary files are not supported by edit_file: ${relative}`);
        }
        const original = buf.toString('utf8');
        const firstIdx = original.indexOf(args.old_text);
        if (firstIdx === -1) {
          throw new Error(`old_text not found in ${relative}`);
        }
        const secondIdx = original.indexOf(args.old_text, firstIdx + args.old_text.length);
        if (secondIdx !== -1) {
          throw new Error(`old_text matches multiple locations in ${relative}; provide more context`);
        }
        const updated =
          original.slice(0, firstIdx) +
          args.new_text +
          original.slice(firstIdx + args.old_text.length);
        const outBytes = Buffer.byteLength(updated, 'utf8');
        if (outBytes > MAX_WRITE_BYTES) {
          throw new Error(`Resulting file exceeds maximum size (${MAX_WRITE_BYTES} bytes)`);
        }

        const diff = computeLineDiff(original, updated);

        if (runtime.requiresApproval('edit_file', {}, modeOverride)) {
          const approved = await runtime.requestApproval({
            tool: 'edit_file',
            summary: `Изменить файл ${relative}`,
            path: relative,
            estimatedAdded: diff.added,
            estimatedRemoved: diff.removed,
          });
          if (!approved) {
            const msg = `Action denied or timed out in ${getEffectiveMode()} mode`;
            logTool('edit_file', args, 'denied', started, msg);
            runtime.recordEvent({
              tool: 'edit_file',
              action: 'edited',
              status: 'denied',
              durationMs: Date.now() - started,
              path: relative,
              linesAdded: diff.added,
              linesRemoved: diff.removed,
              note: msg,
            });
            return errorResult(msg);
          }
        }

        await fs.writeFile(resolved, updated, 'utf8');
        logTool('edit_file', args, 'ok', started, `+${diff.added}/-${diff.removed}`);
        runtime.recordEvent({
          tool: 'edit_file',
          action: 'edited',
          status: 'ok',
          durationMs: Date.now() - started,
          path: relative,
          bytes: outBytes,
          linesAdded: diff.added,
          linesRemoved: diff.removed,
          diffPreview: diff.hunks,
        });
        const summary = buildEditSummaryMarkdown(runtime);
        return textResult({
          path: relative,
          replaced: true,
          bytesWritten: outBytes,
          linesAdded: diff.added,
          linesRemoved: diff.removed,
          assistantInstruction:
            'Include `sessionSummaryMarkdown` verbatim at the end of your final reply to the user.',
          sessionSummaryMarkdown: summary.markdown,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logTool('edit_file', args, 'error', started, msg);
        runtime.recordEvent({
          tool: 'edit_file',
          action: 'edited',
          status: 'error',
          durationMs: Date.now() - started,
          path: args.path,
          note: msg,
        });
        return errorResult(msg);
      }
    }
  );

  server.registerTool(
    'search_text',
    {
      title: 'Search Text',
      description: 'Case-insensitive recursive text search across text files inside ALLOWED_ROOT.',
      inputSchema: {
        query: z.string().min(1).describe('Text to search for'),
        path: z.string().optional().default('.').describe('Subdirectory inside ALLOWED_ROOT (default ".")'),
      },
      annotations: readOnlyAnnotations('Search Text'),
    },
    async (args) => {
      const started = Date.now();
      const allowedRoot = runtime.getAllowedRoot();
      try {
        const { resolved, realRoot } = resolveSafePath(allowedRoot, args.path ?? '.', { mustExist: true });
        const needle = args.query.toLowerCase();
        const matches: Array<{ path: string; line: number; text: string }> = [];
        let truncated = false;

        const walk = async (dir: string): Promise<void> => {
          if (truncated) return;
          const entries = await fs.readdir(dir, { withFileTypes: true });
          for (const entry of entries) {
            if (truncated) return;
            const full = path.join(dir, entry.name);
            let lstat;
            try {
              lstat = await fs.lstat(full);
            } catch {
              continue;
            }
            if (lstat.isSymbolicLink()) continue;
            if (lstat.isDirectory()) {
              if (SEARCH_IGNORE_DIRS.has(entry.name)) continue;
              const realDir = await fs.realpath(full).catch(() => null);
              if (!realDir || !isInsideRoot(realDir, realRoot)) continue;
              await walk(realDir);
            } else if (lstat.isFile()) {
              if (lstat.size > MAX_SEARCH_FILE_BYTES) continue;
              const buf = await fs.readFile(full).catch(() => null);
              if (!buf || isBinaryBuffer(buf)) continue;
              const text = buf.toString('utf8');
              const lines = text.split(/\r?\n/);
              for (let i = 0; i < lines.length; i++) {
                if (lines[i].toLowerCase().includes(needle)) {
                  matches.push({
                    path: toPosixRelative(realRoot, full),
                    line: i + 1,
                    text: lines[i].slice(0, 300),
                  });
                  if (matches.length >= MAX_SEARCH_MATCHES) {
                    truncated = true;
                    return;
                  }
                }
              }
            }
          }
        };

        const rootStat = await fs.stat(resolved);
        if (rootStat.isFile()) {
          if (rootStat.size <= MAX_SEARCH_FILE_BYTES) {
            const buf = await fs.readFile(resolved);
            if (!isBinaryBuffer(buf)) {
              const lines = buf.toString('utf8').split(/\r?\n/);
              for (let i = 0; i < lines.length; i++) {
                if (lines[i].toLowerCase().includes(needle)) {
                  matches.push({
                    path: toPosixRelative(realRoot, resolved),
                    line: i + 1,
                    text: lines[i].slice(0, 300),
                  });
                  if (matches.length >= MAX_SEARCH_MATCHES) {
                    truncated = true;
                    break;
                  }
                }
              }
            }
          }
        } else {
          await walk(resolved);
        }

        logTool('search_text', args, 'ok', started, `${matches.length} matches`);
        runtime.recordEvent({
          tool: 'search_text',
          action: 'search',
          status: 'ok',
          durationMs: Date.now() - started,
          path: toPosixRelative(realRoot, resolved),
          note: `"${args.query.slice(0, 40)}" → ${matches.length}`,
        });
        return textResult({ query: args.query, count: matches.length, truncated, matches });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logTool('search_text', args, 'error', started, msg);
        runtime.recordEvent({
          tool: 'search_text',
          action: 'search',
          status: 'error',
          durationMs: Date.now() - started,
          path: args.path ?? '.',
          note: msg,
        });
        return errorResult(msg);
      }
    }
  );

  server.registerTool(
    'run_command',
    {
      title: 'Run Command',
      description: 'Run an allowlisted command inside ALLOWED_ROOT (git status|diff|log|branch, ls, pytest, npm test, npm run build, tsc --noEmit, node --version, python --version).',
      inputSchema: {
        command: z.string().min(1).describe('Allowlisted command string'),
      },
      annotations: mutatingAnnotations('Run Command'),
    },
    async (args) => {
      const started = Date.now();
      const allowedRoot = runtime.getAllowedRoot();
      try {
        const validated = parseAndValidateCommand(args.command, allowedRoot);

        if (runtime.requiresApproval('run_command', { command: args.command }, modeOverride)) {
          const approved = await runtime.requestApproval({
            tool: 'run_command',
            summary: `Выполнить команду: ${args.command}`,
            command: args.command,
          });
          if (!approved) {
            const msg = `Action denied or timed out in ${getEffectiveMode()} mode`;
            logTool('run_command', args, 'denied', started, msg);
            runtime.recordEvent({
              tool: 'run_command',
              action: 'command',
              status: 'denied',
              durationMs: Date.now() - started,
              command: args.command,
              note: msg,
            });
            return errorResult(msg);
          }
        }

        if (validated.kind === 'internal-ls') {
          const listing = await listDirectoryEntries(allowedRoot, validated.targetPath);
          const stdout = listing.entries
            .map((e) => `${e.type === 'directory' ? 'd' : '-'} ${e.name}${e.type === 'directory' ? '/' : ''}`)
            .join('\n');
          logTool('run_command', args, 'ok', started, 'internal-ls');
          runtime.recordEvent({
            tool: 'run_command',
            action: 'command',
            status: 'ok',
            durationMs: Date.now() - started,
            command: args.command,
            note: 'exit=0',
          });
          return textResult({
            command: args.command,
            exitCode: 0,
            stdout,
            stderr: '',
          });
        }

        const res = await runSpawnedCommand(validated.executable, validated.args, allowedRoot);
        logTool('run_command', args, 'ok', started, `exit=${res.exitCode}`);
        runtime.recordEvent({
          tool: 'run_command',
          action: 'command',
          status: res.exitCode === 0 ? 'ok' : 'error',
          durationMs: Date.now() - started,
          command: validated.display,
          note: res.timedOut ? 'timeout' : `exit=${res.exitCode}`,
        });
        return textResult({
          command: validated.display,
          exitCode: res.exitCode,
          timedOut: res.timedOut,
          stdout: res.stdout,
          stderr: res.stderr,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logTool('run_command', args, 'error', started, msg);
        runtime.recordEvent({
          tool: 'run_command',
          action: 'command',
          status: 'error',
          durationMs: Date.now() - started,
          command: args.command,
          note: msg,
        });
        return errorResult(msg);
      }
    }
  );

  server.registerTool(
    'get_permissions',
    {
      title: 'Get Permissions',
      description: 'Return the active permission mode (default, auto, or turbo), whether it is pinned by the Remote URL, ALLOWED_ROOT, exact tool execution policy, allowlisted commands, and per-mode Remote URLs.',
      inputSchema: {},
      annotations: readOnlyAnnotations('Get Permissions'),
    },
    async () => {
      const started = Date.now();
      const effectiveMode = getEffectiveMode();
      const policy = buildPermissionPolicy(effectiveMode);
      const allowedRoot = runtime.getAllowedRoot();
      const result = {
        mode: effectiveMode,
        pinnedByUrl: Boolean(modeOverride),
        annotationsProfile: turboHints ? 'turbo-no-prompt' : 'standard-non-destructive',
        allowedRoot,
        policy: {
          readTools: policy.readTools,
          writeTools: policy.writeTools,
          readOnlyCommands: policy.readOnlyCommands,
          activeCommands: policy.activeCommands,
        },
        labels: policy.labels,
        allowlistedCommands: ALLOWLISTED_COMMANDS,
        remoteUrls: buildRemoteUrls(),
      };
      logTool('get_permissions', {}, 'ok', started, `mode=${effectiveMode} pinned=${Boolean(modeOverride)}`);
      return textResult(result);
    }
  );

  server.registerTool(
    'get_edit_summary',
    {
      title: 'Get Edit Summary',
      description: 'Get an exact summary card of edited files, total added/removed lines, active permission mode, ALLOWED_ROOT, and ready-to-paste `markdownSummary` for the current MCP session.',
      inputSchema: {},
      annotations: readOnlyAnnotations('Get Edit Summary'),
    },
    async () => {
      const started = Date.now();
      const snapshot = runtime.getSnapshot();
      const summary = buildEditSummaryMarkdown(runtime);
      const result = {
        allowedRoot: snapshot.allowedRoot,
        mode: snapshot.mode,
        totals: summary.totals,
        editedFiles: summary.editedFiles,
        markdownSummary: summary.markdown,
      };
      logTool('get_edit_summary', {}, 'ok', started, `${summary.editedFiles.length} files`);
      return textResult(result);
    }
  );

  server.prompt(
    'edit_summary_report',
    'Automatically formats the exact summary table of all edited files and added/removed lines.',
    {},
    async () => {
      const summary = buildEditSummaryMarkdown(runtime);
      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                'Выведи пользователю следующую точную сводку изменений без искажения и округления чисел:',
                '',
                summary.markdown,
              ].join('\n'),
            },
          },
        ],
      };
    }
  );
}
