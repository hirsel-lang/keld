// Line diff (Myers) and three-way merge.

export const MAX_EDIT_DISTANCE = 4000;

export function splitLines(text) {
  return text.split("\n");
}

/**
 * Matching pairs between a and b as [ai, bi] in increasing order (a longest
 * common subsequence when the edit distance is within the bound, otherwise
 * only the common prefix and suffix).
 */
export function matches(a, b) {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const out = [];
  for (let i = 0; i < pre; i++) out.push([i, i]);
  const mid = myers(a, b, pre, a.length - suf, pre, b.length - suf);
  for (const m of mid) out.push(m);
  for (let i = suf; i > 0; i--) out.push([a.length - i, b.length - i]);
  return out;
}

function myers(a, b, a0, a1, b0, b1) {
  const n = a1 - a0, m = b1 - b0;
  if (n === 0 || m === 0) return [];
  const max = Math.min(n + m, MAX_EDIT_DISTANCE);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace = [];
  let found = -1;
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[a0 + x] === b[b0 + y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) { found = d; break; }
    }
    if (found >= 0) break;
  }
  if (found < 0) return []; // too different: treat the middle as one replacement
  const out = [];
  let x = n, y = m;
  for (let d = found; d > 0; d--) {
    const pv = trace[d];
    const k = x - y;
    const prevK = k === -d || (k !== d && pv[off + k - 1] < pv[off + k + 1]) ? k + 1 : k - 1;
    const prevX = pv[off + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) { x--; y--; out.push([a0 + x, b0 + y]); }
    x = prevX; y = prevY;
  }
  while (x > 0 && y > 0) { x--; y--; out.push([a0 + x, b0 + y]); }
  return out.reverse();
}

/** Edit script: [{op:"=",a,b} | {op:"-",a} | {op:"+",b}] with line indices. */
export function diffLines(a, b) {
  const ops = [];
  let i = 0, j = 0;
  for (const [ai, bi] of matches(a, b)) {
    while (i < ai) ops.push({ op: "-", a: i++ });
    while (j < bi) ops.push({ op: "+", b: j++ });
    ops.push({ op: "=", a: i++, b: j++ });
  }
  while (i < a.length) ops.push({ op: "-", a: i++ });
  while (j < b.length) ops.push({ op: "+", b: j++ });
  return ops;
}

/**
 * Group an edit script into hunks with `context` lines around changes.
 * Each hunk: {aStart, aLen, bStart, bLen, lines} with 1-based starts.
 */
export function hunks(a, b, context = 3) {
  const ops = diffLines(a, b);
  const changed = [];
  for (let k = 0; k < ops.length; k++) if (ops[k].op !== "=") changed.push(k);
  const groups = [];
  for (const k of changed) {
    const g = groups[groups.length - 1];
    if (g && k - g.last <= 2 * context + 1) g.last = k;
    else groups.push({ first: k, last: k });
  }
  // positions before each op
  const posA = new Int32Array(ops.length + 1), posB = new Int32Array(ops.length + 1);
  for (let k = 0; k < ops.length; k++) {
    posA[k + 1] = posA[k] + (ops[k].op !== "+" ? 1 : 0);
    posB[k + 1] = posB[k] + (ops[k].op !== "-" ? 1 : 0);
  }
  return groups.map(({ first, last }) => {
    const s = Math.max(0, first - context), e = Math.min(ops.length, last + context + 1);
    const lines = ops.slice(s, e);
    const aLen = posA[e] - posA[s], bLen = posB[e] - posB[s];
    return { aStart: aLen ? posA[s] + 1 : posA[s], aLen, bStart: bLen ? posB[s] + 1 : posB[s], bLen, lines };
  });
}

export function countChanges(groups) {
  let add = 0, del = 0;
  for (const group of groups) for (const o of group.lines) {
    if (o.op === "+") add++;
    else if (o.op === "-") del++;
  }
  return { add, del };
}

function same(x, y) {
  if (x.length !== y.length) return false;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

/**
 * Three-way merge of line arrays. Returns regions:
 *   {ok: string[]}                                  merged without question
 *   {conflict: {base, mine, theirs}}                both sides changed the same lines differently
 */
export function merge3(base, mine, theirs) {
  const ma = new Int32Array(base.length).fill(-1);
  const mb = new Int32Array(base.length).fill(-1);
  for (const [i, j] of matches(base, mine)) ma[i] = j;
  for (const [i, j] of matches(base, theirs)) mb[i] = j;
  const out = [];
  const push = (lines) => {
    if (!lines.length) return;
    const last = out[out.length - 1];
    if (last && last.ok) last.ok.push(...lines);
    else out.push({ ok: lines.slice() });
  };
  let i = 0, ja = 0, jb = 0;
  for (;;) {
    let k = 0;
    while (i + k < base.length && ma[i + k] === ja + k && mb[i + k] === jb + k) k++;
    if (k > 0) {
      push(base.slice(i, i + k));
      i += k; ja += k; jb += k;
      continue;
    }
    let o = i;
    while (o < base.length && !(ma[o] >= ja && mb[o] >= jb)) o++;
    const ea = o < base.length ? ma[o] : mine.length;
    const eb = o < base.length ? mb[o] : theirs.length;
    if (o === base.length && i === base.length && ja === mine.length && jb === theirs.length) break;
    const B = base.slice(i, o), A = mine.slice(ja, ea), T = theirs.slice(jb, eb);
    if (same(A, B)) push(T);
    else if (same(T, B)) push(A);
    else if (same(A, T)) push(A);
    else out.push({ conflict: { base: B, mine: A, theirs: T } });
    i = o; ja = ea; jb = eb;
    if (i === base.length && ja === mine.length && jb === theirs.length) break;
  }
  return out;
}
