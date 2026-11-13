// 学习页上改过的文字原地标出改了什么（11-04 STM32 项目真用，学习者要“旧的划一道横线，新的写在后面”）：
// 从第一版到现在按行比，删掉的行划线、新加的行接在后面；一行换一行、只改了中间一段时，只划那一段（行内用 ~~ ~~）。

export type TextChange =
  { kind: 'same'; text: string } | { kind: 'del'; text: string } | { kind: 'ins'; text: string };

/**
 * 第一版 before → 现在 after：按行比出的一串段落，同类相邻的并成一段。inline = false：一行换一行也不并成行内划线
 * （只标新的、不显示删掉的时候用，改过的那行整行算新加的）。
 * 注意：这样切出来的每一段不一定是完整的 Markdown（表格、代码块、多行公式会被从中间切开），不能各自单独解析；
 * 要分段显示用 blockChanges，要标出改过的行用 changedLines。
 */
export function textChanges(before: string, after: string, inline = true): TextChange[] {
  const out = diffUnits(before.split('\n'), after.split('\n'), '\n');
  return inline ? inlineOneLine(out) : out;
}

/**
 * 按 Markdown 的块比（表格、代码块、多行公式、列表各算一整块，不从中间切开）：每一段都能单独解析。
 * 改了表格里一行，整张旧表算删掉、整张新表算新加；单行的段落一换一时仍并成行内划线。
 */
export function blockChanges(before: string, after: string): TextChange[] {
  return inlineOneLine(diffUnits(mdBlocks(before), mdBlocks(after), '\n\n'), '\n\n');
}

/** after 里新加的、改过的行（行号从 1 起）；只删了东西时是空的。 */
export function changedLines(before: string, after: string): Set<number> {
  const out = new Set<number>();
  let n = 0;
  for (const c of diffUnits(before.split('\n'), after.split('\n'), '\n')) {
    if (c.kind === 'del') continue;
    for (const line of c.text.split('\n')) {
      n++;
      if (c.kind === 'ins' && line.trim() !== '') out.add(n);
    }
  }
  return out;
}

/**
 * 把 Markdown 切成块：空行分开；代码围栏、$$ … $$ 里面的空行不算；空行后面缩进的行（列表项的续段、嵌套的列表）
 * 接在前一块上。
 */
export function mdBlocks(text: string): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  let fence: string | undefined;
  let math = false;
  let gap = false;
  const flush = () => {
    if (cur.length > 0) out.push(cur.join('\n'));
    cur = [];
  };
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (fence !== undefined) {
      cur.push(line);
      if (t.startsWith(fence) && /^(?:`+|~+)$/.test(t)) fence = undefined;
      continue;
    }
    if (math) {
      cur.push(line);
      if (t.endsWith('$$')) math = false;
      continue;
    }
    if (t === '') {
      gap = true;
      continue;
    }
    if (gap) {
      if (cur.length > 0 && /^(?: {2,}|\t)/.test(line)) cur.push('');
      else flush();
      gap = false;
    }
    const f = /^(`{3,}|~{3,})/.exec(t);
    if (f?.[1] !== undefined) fence = f[1];
    else if (t.startsWith('$$') && !(t.length > 2 && t.endsWith('$$'))) math = true;
    cur.push(line);
  }
  flush();
  return out;
}

/** 最长公共子序列比两串单位（行或块），同类相邻的用 sep 并成一段。 */
function diffUnits(a: string[], b: string[], sep: string): TextChange[] {
  // 页面上一块文字几十到一两百行，平方够用；表摊平成一维，at(i, j) = a[i..] 与 b[j..] 的长度
  const n = a.length;
  const m = b.length;
  const table = new Int32Array((n + 1) * (m + 1));
  const at = (i: number, j: number): number => table[i * (m + 1) + j] ?? 0;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * (m + 1) + j] =
        a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const rows: { kind: TextChange['kind']; line: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    const x = a[i];
    const y = b[j];
    if (x !== undefined && x === y) {
      rows.push({ kind: 'same', line: x });
      i++;
      j++;
    } else if (x !== undefined && (y === undefined || at(i + 1, j) >= at(i, j + 1))) {
      rows.push({ kind: 'del', line: x });
      i++;
    } else {
      rows.push({ kind: 'ins', line: y ?? '' });
      j++;
    }
  }

  const out: TextChange[] = [];
  for (const r of rows) {
    const last = out.at(-1);
    if (last?.kind === r.kind) last.text += `${sep}${r.line}`;
    else out.push({ kind: r.kind, text: r.line });
  }
  return out;
}

/** 删一行、加一行，且两行开头结尾大半相同：并成一段“same”，中间改的那段用 ~~ ~~ 划掉、新的紧跟在后面。 */
function inlineOneLine(parts: TextChange[], sep = '\n'): TextChange[] {
  const out: TextChange[] = [];
  for (let k = 0; k < parts.length; k++) {
    const d = parts[k];
    if (d === undefined) continue;
    const s = parts[k + 1];
    if (d.kind === 'del' && s?.kind === 'ins' && !d.text.includes('\n') && !s.text.includes('\n')) {
      const merged = inlineMark(d.text, s.text);
      if (merged !== undefined) {
        out.push({ kind: 'same', text: merged });
        k++;
        continue;
      }
    }
    out.push(d);
  }
  // 并完再把相邻的 same 接起来
  const joined: TextChange[] = [];
  for (const p of out) {
    const last = joined.at(-1);
    if (last?.kind === 'same' && p.kind === 'same') last.text += `${sep}${p.text}`;
    else joined.push({ ...p });
  }
  return joined;
}

const WORDISH = /[A-Za-z0-9.]/;
// 落在这些记号中间就会弄坏 Markdown / 公式 / 代码，碰到就整行划
const RISKY = /[$`*_~[\]<>|\\]/;

function inlineMark(oldLine: string, newLine: string): string | undefined {
  let p = 0;
  while (p < oldLine.length && p < newLine.length && oldLine[p] === newLine[p]) p++;
  let s = 0;
  while (
    s < oldLine.length - p &&
    s < newLine.length - p &&
    oldLine[oldLine.length - 1 - s] === newLine[newLine.length - 1 - s]
  ) {
    s++;
  }
  // 不在英文词、数字中间切开（144 → 143 整个数划掉，不只划最后一位）
  while (p > 0 && WORDISH.test(oldLine[p - 1] ?? '') && WORDISH.test(oldLine[p] ?? '')) p--;
  while (
    s > 0 &&
    WORDISH.test(oldLine[oldLine.length - s] ?? '') &&
    WORDISH.test(oldLine[oldLine.length - s - 1] ?? '')
  ) {
    s--;
  }
  const prefix = oldLine.slice(0, p);
  const suffix = oldLine.slice(oldLine.length - s);
  const gone = oldLine.slice(p, oldLine.length - s);
  const added = newLine.slice(p, newLine.length - s);
  const shorter = Math.min(oldLine.length, newLine.length);
  if (gone.trim() === '' || gone.trim() !== gone) return undefined;
  if (prefix.length + suffix.length < shorter * 0.3) return undefined;
  if (RISKY.test(gone) || RISKY.test(added)) return undefined;
  for (const c of ['$', '`', '*']) {
    if (prefix.split(c).length % 2 === 0) return undefined;
  }
  // ~~ 两边各加一个发丝空格（U+200A，算空白）：中文紧挨着标点时，GFM 的删除线按“左右侧”规则认不出来
  return `${prefix}\u200a~~${gone}~~\u200a${added}${suffix}`;
}
