import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface SafePathOptions {
  mustExist?: boolean;
}

const isWindows = process.platform === 'win32';

function normalizeForCompare(p: string): string {
  const resolved = path.resolve(p);
  return isWindows ? resolved.toLowerCase() : resolved;
}

export function isInsideRoot(candidate: string, realRoot: string): boolean {
  const c = normalizeForCompare(candidate);
  const r = normalizeForCompare(realRoot);
  if (c === r) return true;
  const rWithSep = r.endsWith(path.sep) ? r : r + path.sep;
  return c.startsWith(rWithSep);
}

export function getRealRoot(rootDir: string): string {
  if (!rootDir || typeof rootDir !== 'string') {
    throw new Error('ALLOWED_ROOT is not configured');
  }
  const abs = path.resolve(rootDir);
  if (!fs.existsSync(abs)) {
    throw new Error(`ALLOWED_ROOT does not exist: ${abs}`);
  }
  const real = fs.realpathSync(abs);
  const stat = fs.statSync(real);
  if (!stat.isDirectory()) {
    throw new Error(`ALLOWED_ROOT is not a directory: ${real}`);
  }
  return real;
}

/**
 * Resolves a user-supplied path strictly within ALLOWED_ROOT.
 * Blocks NUL bytes, path traversal (`..`), absolute paths outside root,
 * and symlinks/junctions escaping ALLOWED_ROOT.
 */
export function resolveSafePath(
  rootDir: string,
  userPath: string,
  options: SafePathOptions = {}
): { resolved: string; relative: string; realRoot: string } {
  if (typeof userPath !== 'string') {
    throw new Error('Path must be a string');
  }
  if (userPath.includes('\0')) {
    throw new Error('Path contains invalid NUL byte');
  }

  const realRoot = getRealRoot(rootDir);
  const raw = userPath.trim() === '' ? '.' : userPath.trim();

  const candidate = path.isAbsolute(raw)
    ? path.resolve(raw)
    : path.resolve(realRoot, raw);

  if (!isInsideRoot(candidate, realRoot)) {
    throw new Error('Access denied: path escapes ALLOWED_ROOT');
  }

  // Check every existing path segment from root down to candidate for symlink escapes
  const relFromRoot = path.relative(realRoot, candidate);
  if (relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
    throw new Error('Access denied: path escapes ALLOWED_ROOT');
  }

  const segments = relFromRoot ? relFromRoot.split(path.sep) : [];
  let current = realRoot;
  for (const seg of segments) {
    current = path.join(current, seg);
    if (!fs.existsSync(current)) {
      // Check if it is a dangling symlink via lstatSync
      try {
        const lstat = fs.lstatSync(current);
        if (lstat.isSymbolicLink()) {
          throw new Error('Access denied: dangling or escaping symlink');
        }
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
          break;
        }
        throw err;
      }
      break;
    }
    const realStep = fs.realpathSync(current);
    if (!isInsideRoot(realStep, realRoot)) {
      throw new Error('Access denied: symlink target escapes ALLOWED_ROOT');
    }
  }

  let finalResolved = candidate;
  if (fs.existsSync(candidate)) {
    const realTarget = fs.realpathSync(candidate);
    if (!isInsideRoot(realTarget, realRoot)) {
      throw new Error('Access denied: target escapes ALLOWED_ROOT');
    }
    finalResolved = realTarget;
  } else {
    if (options.mustExist) {
      throw new Error(`Path not found: ${toPosixRelative(realRoot, candidate)}`);
    }
    // Walk up to nearest existing ancestor and verify its realpath
    let ancestor = path.dirname(candidate);
    while (!fs.existsSync(ancestor)) {
      const parent = path.dirname(ancestor);
      if (parent === ancestor) break;
      ancestor = parent;
    }
    if (!fs.existsSync(ancestor)) {
      throw new Error('Access denied: invalid ancestor directory');
    }
    const realAncestor = fs.realpathSync(ancestor);
    if (!isInsideRoot(realAncestor, realRoot)) {
      throw new Error('Access denied: parent directory escapes ALLOWED_ROOT');
    }
    const tail = path.relative(ancestor, candidate);
    finalResolved = path.resolve(realAncestor, tail);
    if (!isInsideRoot(finalResolved, realRoot)) {
      throw new Error('Access denied: resolved target escapes ALLOWED_ROOT');
    }
  }

  return {
    resolved: finalResolved,
    relative: toPosixRelative(realRoot, finalResolved),
    realRoot,
  };
}

export function toPosixRelative(realRoot: string, target: string): string {
  const rel = path.relative(realRoot, target);
  if (!rel) return '.';
  return rel.split(path.sep).join('/');
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(String(a), 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(String(b), 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

const SHELL_META_RE = /[;|&$`><(){}\r\n]/;

function tokenizeCommand(command: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaping = false;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === '\\' && quote === "'") {
      current += ch;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }

  if (quote) {
    throw new Error('Unclosed quote in command');
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

export type ValidatedCommand =
  | { kind: 'internal-ls'; targetPath: string }
  | { kind: 'spawn'; executable: string; args: string[]; display: string };

const ALLOWED_GIT_SUBCOMMANDS = new Set(['status', 'diff', 'log', 'branch']);
const FORBIDDEN_GIT_FLAGS = new Set([
  '-c',
  '--config-env',
  '--exec-path',
  '--git-dir',
  '--work-tree',
  '--upload-pack',
  '--receive-pack',
  '--output',
  '-o',
]);

function resolveNpmCliJs(): string {
  const candidates = [
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('Could not locate npm-cli.js for safe execution');
}

function validateSafeRelativeArg(arg: string, rootDir: string): void {
  if (arg.startsWith('-')) return;
  resolveSafePath(rootDir, arg, { mustExist: false });
}

export function parseAndValidateCommand(command: string, rootDir: string): ValidatedCommand {
  if (typeof command !== 'string') {
    throw new Error('Command must be a string');
  }
  const trimmed = command.trim();
  if (!trimmed) {
    throw new Error('Command is empty');
  }
  if (trimmed.length > 300) {
    throw new Error('Command is too long');
  }
  if (SHELL_META_RE.test(trimmed)) {
    throw new Error('Shell metacharacters are not allowed');
  }

  const tokens = tokenizeCommand(trimmed);
  if (tokens.length === 0) {
    throw new Error('Command is empty');
  }

  const bin = tokens[0].toLowerCase();
  const rest = tokens.slice(1);

  if (bin === 'ls') {
    const pathArgs = rest.filter((t) => !t.startsWith('-'));
    if (pathArgs.length > 1) {
      throw new Error('ls supports at most one path argument');
    }
    const target = pathArgs[0] ?? '.';
    resolveSafePath(rootDir, target, { mustExist: true });
    return { kind: 'internal-ls', targetPath: target };
  }

  if (bin === 'git') {
    if (rest.length === 0) {
      throw new Error('Specify a git subcommand: status, diff, log, branch');
    }
    const sub = rest[0].toLowerCase();
    if (!ALLOWED_GIT_SUBCOMMANDS.has(sub)) {
      throw new Error(`Disallowed git subcommand "${sub}". Allowed: status, diff, log, branch`);
    }
    for (const arg of rest.slice(1)) {
      const flagName = arg.split('=')[0];
      if (FORBIDDEN_GIT_FLAGS.has(flagName)) {
        throw new Error(`Disallowed git flag "${flagName}"`);
      }
      if (!arg.startsWith('-')) {
        if (arg.includes('..')) {
          throw new Error('Path traversal in git arguments is not allowed');
        }
        if (sub === 'branch' && (rest.includes('-d') || rest.includes('-D') || rest.includes('-m') || rest.includes('-M'))) {
          throw new Error('Destructive git branch operations are not allowed');
        }
      }
    }
    return { kind: 'spawn', executable: 'git', args: rest, display: `git ${rest.join(' ')}` };
  }

  if (bin === 'pytest') {
    const allowedFlags = new Set(['-q', '-v', '-vv', '-s', '--version', '--collect-only', '-x', '--maxfail=1', '-k']);
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i];
      if (arg === '-k') {
        const expr = rest[++i];
        if (!expr || !/^[A-Za-z0-9_.\- ]+$/.test(expr)) {
          throw new Error('Invalid -k filter expression for pytest');
        }
        continue;
      }
      if (arg.startsWith('-')) {
        if (!allowedFlags.has(arg)) {
          throw new Error(`Disallowed pytest flag "${arg}"`);
        }
      } else {
        validateSafeRelativeArg(arg, rootDir);
      }
    }
    return {
      kind: 'spawn',
      executable: isWindows ? 'python' : 'pytest',
      args: isWindows ? ['-m', 'pytest', ...rest] : rest,
      display: `pytest ${rest.join(' ')}`.trim(),
    };
  }

  if (bin === 'npm') {
    const isTest =
      (rest.length === 1 && rest[0] === 'test') ||
      (rest.length === 2 && rest[0] === 'run' && rest[1] === 'test');
    const isBuild = rest.length === 2 && rest[0] === 'run' && rest[1] === 'build';
    if (!isTest && !isBuild) {
      throw new Error('Only "npm test", "npm run test", or "npm run build" is allowed for npm');
    }
    const npmCli = resolveNpmCliJs();
    return {
      kind: 'spawn',
      executable: process.execPath,
      args: [npmCli, ...rest],
      display: `npm ${rest.join(' ')}`,
    };
  }

  if (bin === 'tsc' && rest.length === 1 && rest[0] === '--noEmit') {
    const localTsc = path.join(getRealRoot(rootDir), 'node_modules', 'typescript', 'bin', 'tsc');
    if (!fs.existsSync(localTsc)) {
      throw new Error('Local TypeScript compiler not found in ALLOWED_ROOT/node_modules/typescript');
    }
    return {
      kind: 'spawn',
      executable: process.execPath,
      args: [localTsc, '--noEmit'],
      display: 'tsc --noEmit',
    };
  }

  if (bin === 'node' && rest.length === 1 && rest[0] === '--version') {
    return { kind: 'spawn', executable: process.execPath, args: ['--version'], display: 'node --version' };
  }

  if (bin === 'python' && rest.length === 1 && rest[0] === '--version') {
    return { kind: 'spawn', executable: 'python', args: ['--version'], display: 'python --version' };
  }

  throw new Error(
    `Command "${tokens[0]}" is not in the allowlist. Allowed: git (status|diff|log|branch), ls, pytest, npm test, npm run build, tsc --noEmit, node --version, python --version`
  );
}

/**
 * Returns true for strictly read-only allowlisted commands that run without prompt in `auto` mode.
 */
export function isReadOnlyCommand(command: string): boolean {
  const trimmed = String(command || '').trim();
  if (!trimmed || SHELL_META_RE.test(trimmed)) return false;
  let tokens: string[];
  try {
    tokens = tokenizeCommand(trimmed);
  } catch {
    return false;
  }
  if (!tokens.length) return false;
  const bin = tokens[0].toLowerCase();
  const rest = tokens.slice(1);
  if (bin === 'ls') return true;
  if (bin === 'git' && rest.length >= 1 && ALLOWED_GIT_SUBCOMMANDS.has(rest[0].toLowerCase())) {
    return true;
  }
  if ((bin === 'node' || bin === 'python') && rest.length === 1 && rest[0] === '--version') {
    return true;
  }
  return false;
}

const SECRET_KEY_RE = /(api[_-]?key|secret|token|password|authorization|cookie)/i;

export function redactLogMeta(meta: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (SECRET_KEY_RE.test(k)) {
      out[k] = '[REDACTED]';
    } else if (k === 'content' || k === 'old_text' || k === 'new_text') {
      out[k] = typeof v === 'string' ? `[${v.length} chars]` : '[REDACTED]';
    } else if (typeof v === 'string' && v.length > 200) {
      out[k] = v.slice(0, 200) + '...';
    } else {
      out[k] = v;
    }
  }
  return out;
}
