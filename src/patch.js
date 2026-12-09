// A proposal's live hunks as a patch the worker applies itself: `git apply --cached` stages it, `git apply -R` reverts it
// in the working tree. The plugin never applies it. Pure.

const MARK = { ctx: ' ', add: '+', del: '-' };
// Paths of letters, digits and `._/+@,:=~-` go as they are; any other byte makes git's C-quoted form, which `git apply` reads.
const PLAIN = /^[\w./+@,:=~-]+$/;
const ESC = { '"': '\\"', '\\': '\\\\', '\t': '\\t', '\n': '\\n', '\r': '\\r' };

/** `prefix + path` as a patch header names it: as is, or C-quoted (octal escapes for control and non-ASCII bytes). */
export function quotePath(prefix, path) {
  const s = prefix + path;
  if (PLAIN.test(s)) return s;
  let out = '"';
  for (const b of Buffer.from(s, 'utf8')) {
    const c = String.fromCharCode(b);
    if (ESC[c]) out += ESC[c];
    else if (b < 0x20 || b >= 0x7f) out += `\\${b.toString(8).padStart(3, '0')}`;
    else out += c;
  }
  return `${out}"`;
}

/** The header lines of file entry `f` (a view's, with its status, paths and modes) for a patch of its text hunks. */
function fileHeader(f) {
  const from = f.oldPath ?? f.path;
  const out = [`diff --git ${quotePath('a/', from)} ${quotePath('b/', f.path)}`];
  if (f.status === 'added') out.push(`new file mode ${f.newMode ?? '100644'}`);
  else if (f.status === 'deleted') out.push(`deleted file mode ${f.oldMode ?? '100644'}`);
  else if (f.oldMode && f.newMode && f.oldMode !== f.newMode) out.push(`old mode ${f.oldMode}`, `new mode ${f.newMode}`);
  if (f.oldPath) out.push(`rename from ${quotePath('', f.oldPath)}`, `rename to ${quotePath('', f.path)}`);
  out.push(`--- ${f.status === 'added' ? '/dev/null' : quotePath('a/', from)}`, `+++ ${f.status === 'deleted' ? '/dev/null' : quotePath('b/', f.path)}`);
  return out;
}

/**
 * The unified diff of `hunks` (FileHunks of a view), each file's hunks under its header, in the order they come; `files`
 * are that view's entries (for status, paths and modes). File-level hunks (binary, too large, mode or name only) have no
 * lines to patch and are left out. Null when no text hunk is left.
 */
export function patchOf(hunks, files) {
  const text = hunks.filter((h) => h.kind === 'text');
  if (!text.length) return null;
  const out = [];
  let file = null;
  for (const h of text) {
    if (h.file !== file) {
      file = h.file;
      const f = files.find((x) => x.path === file);
      out.push(...fileHeader(f ?? { path: file, oldPath: null, status: h.fileStatus }));
    }
    out.push(h.header);
    for (const l of h.lines) {
      out.push(MARK[l.t] + l.text);
      if (l.noEol) out.push('\\ No newline at end of file');
    }
  }
  return `${out.join('\n')}\n`;
}
