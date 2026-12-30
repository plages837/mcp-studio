export interface DiffLine {
  type: 'ctx' | 'add' | 'del';
  line: string;
  oldNum?: number;
  newNum?: number;
}

export interface LineDiffResult {
  added: number;
  removed: number;
  hunks: DiffLine[];
}

const MAX_LCS_LINES = 1200;
const MAX_PREVIEW_LINES = 80;

function splitLines(text: string): string[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function trimPreview(lines: DiffLine[]): DiffLine[] {
  if (lines.length <= MAX_PREVIEW_LINES) return lines;
  // Prefer showing changed lines plus small context
  const out: DiffLine[] = [];
  for (let i = 0; i < lines.length && out.length < MAX_PREVIEW_LINES; i++) {
    const cur = lines[i];
    if (cur.type !== 'ctx') {
      out.push(cur);
    } else {
      const prevChanged = i > 0 && lines[i - 1].type !== 'ctx';
      const nextChanged = i + 1 < lines.length && lines[i + 1].type !== 'ctx';
      if (prevChanged || nextChanged) out.push(cur);
    }
  }
  return out.length > 0 ? out : lines.slice(0, MAX_PREVIEW_LINES);
}

/**
 * Computes exact line-level additions and removals between two UTF-8 strings.
 * Uses prefix/suffix trimming + LCS DP (with frequency fallback for huge files).
 */
export function computeLineDiff(before: string, after: string): LineDiffResult {
  const a = splitLines(before);
  const b = splitLines(after);

  if (a.length === 0 && b.length === 0) {
    return { added: 0, removed: 0, hunks: [] };
  }

  // Common prefix
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }

  // Common suffix
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);

  const hunks: DiffLine[] = [];
  if (prefix > 0) {
    const ctxStart = Math.max(0, prefix - 2);
    for (let i = ctxStart; i < prefix; i++) {
      hunks.push({ type: 'ctx', line: a[i].slice(0, 240), oldNum: i + 1, newNum: i + 1 });
    }
  }

  let added = 0;
  let removed = 0;

  if (aMid.length === 0 && bMid.length === 0) {
    return { added: 0, removed: 0, hunks: [] };
  }

  if (aMid.length * bMid.length <= MAX_LCS_LINES * MAX_LCS_LINES) {
    const m = aMid.length;
    const n = bMid.length;
    const dp: Uint32Array[] = new Array(m + 1);
    for (let i = 0; i <= m; i++) {
      dp[i] = new Uint32Array(n + 1);
    }
    for (let i = m - 1; i >= 0; i--) {
      const row = dp[i];
      const nextRow = dp[i + 1];
      const aLine = aMid[i];
      for (let j = n - 1; j >= 0; j--) {
        if (aLine === bMid[j]) {
          row[j] = nextRow[j + 1] + 1;
        } else {
          row[j] = nextRow[j] >= row[j + 1] ? nextRow[j] : row[j + 1];
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (aMid[i] === bMid[j]) {
        hunks.push({
          type: 'ctx',
          line: aMid[i].slice(0, 240),
          oldNum: prefix + i + 1,
          newNum: prefix + j + 1,
        });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        removed++;
        hunks.push({ type: 'del', line: aMid[i].slice(0, 240), oldNum: prefix + i + 1 });
        i++;
      } else {
        added++;
        hunks.push({ type: 'add', line: bMid[j].slice(0, 240), newNum: prefix + j + 1 });
        j++;
      }
    }
    while (i < m) {
      removed++;
      hunks.push({ type: 'del', line: aMid[i].slice(0, 240), oldNum: prefix + i + 1 });
      i++;
    }
    while (j < n) {
      added++;
      hunks.push({ type: 'add', line: bMid[j].slice(0, 240), newNum: prefix + j + 1 });
      j++;
    }
  } else {
    // Fast multiset diff fallback for very large files
    const counts = new Map<string, number>();
    for (const line of aMid) counts.set(line, (counts.get(line) || 0) + 1);
    for (const line of bMid) {
      const c = counts.get(line) || 0;
      if (c > 0) {
        counts.set(line, c - 1);
      } else {
        added++;
        if (hunks.length < MAX_PREVIEW_LINES) {
          hunks.push({ type: 'add', line: line.slice(0, 240) });
        }
      }
    }
    for (const [line, rem] of counts) {
      if (rem > 0) {
        removed += rem;
        for (let k = 0; k < rem && hunks.length < MAX_PREVIEW_LINES; k++) {
          hunks.push({ type: 'del', line: line.slice(0, 240) });
        }
      }
    }
  }

  if (suffix > 0) {
    const endCtx = Math.min(2, suffix);
    for (let k = 0; k < endCtx; k++) {
      const oldIdx = a.length - suffix + k;
      const newIdx = b.length - suffix + k;
      hunks.push({
        type: 'ctx',
        line: a[oldIdx].slice(0, 240),
        oldNum: oldIdx + 1,
        newNum: newIdx + 1,
      });
    }
  }

  return {
    added,
    removed,
    hunks: trimPreview(hunks),
  };
}
