// Small dependency-free line diff for human approval previews.

function splitLines(text) {
  if (text === '') return [];
  const normalized = String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

export function buildDiff(oldText, newText, { maxLines = 500, context = 2 } = {}) {
  const a = splitLines(oldText ?? '');
  const b = splitLines(newText ?? '');
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < a.length - prefix && suffix < b.length - prefix
    && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix += 1;

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);
  let ops = [];
  if (aMid.length === 0) {
    ops = bMid.map((line) => ({ type: 'add', line }));
  } else if (bMid.length === 0) {
    ops = aMid.map((line) => ({ type: 'del', line }));
  } else if (aMid.length * bMid.length > 160000) {
    // Large edit: show removed and added blocks instead of a quadratic LCS table.
    ops = [...aMid.map((line) => ({ type: 'del', line })), ...bMid.map((line) => ({ type: 'add', line }))];
  } else {
    const n = aMid.length;
    const m = bMid.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = aMid[i] === bMid[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (aMid[i] === bMid[j]) {
        ops.push({ type: 'same', line: aMid[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ type: 'del', line: aMid[i] });
        i += 1;
      } else {
        ops.push({ type: 'add', line: bMid[j] });
        j += 1;
      }
    }
    while (i < n) ops.push({ type: 'del', line: aMid[i++] });
    while (j < m) ops.push({ type: 'add', line: bMid[j++] });
  }

  // Keep a little context around changes and collapse long unchanged runs.
  const kept = [];
  for (let idx = 0; idx < ops.length; idx++) {
    if (ops[idx].type !== 'same') {
      kept.push(idx);
    }
  }
  const include = new Set();
  for (const idx of kept) {
    for (let k = Math.max(0, idx - context); k <= Math.min(ops.length - 1, idx + context); k++) include.add(k);
  }
  // Prefix/suffix context.
  for (let k = 0; k < Math.min(context, prefix); k++) include.add(k);
  const baseOffset = prefix;

  const out = [];
  let lastIndex = -1;
  let skipped = 0;
  const push = (type, line, oldNo = null, newNo = null) => out.push({ type, text: line, oldNo, newNo });

  const full = [];
  for (let k = 0; k < prefix; k++) full.push({ type: 'same', line: a[k] });
  for (const op of ops) full.push(op);
  for (let k = 0; k < suffix; k++) {
    full.push({ type: 'same', line: a[a.length - suffix + k] });
  }
  let oldNo = 1;
  let newNo = 1;
  const meta = full.map((op) => {
    const entry = { ...op, oldNo: op.type !== 'add' ? oldNo : null, newNo: op.type !== 'del' ? newNo : null };
    if (op.type !== 'add') oldNo += 1;
    if (op.type !== 'del') newNo += 1;
    return entry;
  });

  for (let idx = 0; idx < meta.length; idx++) {
    const op = meta[idx];
    const nearChange = op.type !== 'same' || include.has(idx) || include.has(idx - prefix);
    if (nearChange) {
      if (skipped > 0) {
        push('skip', `… 省略 ${skipped} 行未修改内容 …`);
        skipped = 0;
      }
      push(op.type, op.line, op.oldNo, op.newNo);
      lastIndex = idx;
      if (out.length >= maxLines) break;
    } else {
      skipped += 1;
    }
  }
  if (skipped > 0 && out.length < maxLines) push('skip', `… 省略 ${skipped} 行未修改内容 …`);

  const additions = meta.filter((x) => x.type === 'add').length;
  const deletions = meta.filter((x) => x.type === 'del').length;
  return {
    lines: out.slice(0, maxLines),
    additions,
    deletions,
    truncated: out.length > maxLines || full.length > maxLines * 4,
    oldLineCount: a.length,
    newLineCount: b.length,
  };
}

export function formatDiffForText(lines) {
  return lines.map((l) => (l.type === 'add' ? '+ ' : l.type === 'del' ? '- ' : l.type === 'skip' ? '  ' : '  ') + l.text).join('\n');
}
