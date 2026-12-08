/**
 * The most DP cells `lineDiff` spends on the lines between the common head and tail; past it the middle is shown as
 * deleted, then added (still a correct diff, only not a minimal one).
 */
export const MAX_LCS_CELLS = 4_000_000;

// The lengths of the common head and of the common tail after it.
function common(a, b) {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return { head, tail };
}

/** The work `lineDiff(a, b)` does beyond its linear scans: the DP cells of its middle (none past MAX_LCS_CELLS). */
export function lineDiffCells(a, b) {
  const { head, tail } = common(a, b);
  const cells = (a.length - head - tail + 1) * (b.length - head - tail + 1);
  return cells <= MAX_LCS_CELLS ? cells : 0;
}

/**
 * Line diff of `a` → `b` (arrays of strings), the one diff of spec versions and of user edits (proposed → yours).
 * Rows in order: `{kind: 'ctx'|'del'|'add', oldN, newN, text}`, 1-based line numbers, null on the side a row lacks;
 * within a changed run deletions come before additions. Pure: common head and tail, then an LCS of the middle.
 */
export function lineDiff(a, b) {
  const { head, tail } = common(a, b);
  const rows = [];
  const ctx = (i, j) => rows.push({ kind: 'ctx', oldN: i + 1, newN: j + 1, text: a[i] });
  for (let i = 0; i < head; i++) ctx(i, i);
  const n = a.length - head - tail;
  const m = b.length - head - tail;
  const del = [];
  const add = [];
  const flush = () => {
    for (const i of del) rows.push({ kind: 'del', oldN: i + 1, newN: null, text: a[i] });
    for (const j of add) rows.push({ kind: 'add', oldN: null, newN: j + 1, text: b[j] });
    del.length = 0;
    add.length = 0;
  };
  if (n && m && (n + 1) * (m + 1) <= MAX_LCS_CELLS) {
    // lcs[i * (m + 1) + j]: LCS length of a[head+i..] and b[head+j..] within the middle.
    const w = m + 1;
    const lcs = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * w + j] = a[head + i] === b[head + j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[head + i] === b[head + j]) { flush(); ctx(head + i, head + j); i++; j++; }
      else if (j >= m || (i < n && lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) { del.push(head + i); i++; }
      else { add.push(head + j); j++; }
    }
  } else {
    for (let i = 0; i < n; i++) del.push(head + i);
    for (let j = 0; j < m; j++) add.push(head + j);
  }
  flush();
  for (let k = 0; k < tail; k++) ctx(a.length - tail + k, b.length - tail + k);
  return rows;
}
