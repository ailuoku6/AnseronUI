// Compiler-owned Lean terms only. Strings are interned as equality classes.
// Numbers represent safe integer numerators divided by a power of two. All arithmetic and reads emit obligations.
export const max = Number.MAX_SAFE_INTEGER;
export function requireProof(ok, reason) {
  if (!ok) throw Error('Unsupported proof: ' + reason);
}
export function and(xs) {
  return [...new Set(xs.filter((x) => x !== 'True'))].map((x) => '(' + x + ')').join(' ∧ ') || 'True';
}
export function guard(path, goal) {
  return path.length ? '(' + and(path) + ' → ' + goal + ')' : goal;
}
export const integer = (t, lo = -max, hi = max) => ({ kind: 'number', t, lo, hi });
export function literal(n) {
  requireProof(Number.isSafeInteger(n), 'unsafe or fractional literal');
  return integer('(' + n + ' : Int)', n, n);
}
export const bool = (t) => ({ kind: 'boolean', t });
export function expect(v, kind) {
  requireProof(v?.kind === kind, 'expected ' + kind);
  return v.t;
}
export const record = (entries) => ({ kind: 'record', fields: new Map(entries) });
export const array = (items) => ({ kind: 'array', items });
export function field(v, name) {
  if (v.kind === 'array' && name === 'length') return literal(v.items.length);
  requireProof(v.kind === 'record' && v.fields.has(name), 'missing field ' + name);
  return v.fields.get(name);
}
export function choose(c, a, b) {
  requireProof(a.kind === b.kind, 'branch types differ');
  if (a.kind === 'record') {
    requireProof(a.fields.size === b.fields.size, 'branch record shapes differ');
    return record([...a.fields].map(([k, v]) => [k, choose(c, v, field(b, k))]));
  }
  if (a.kind === 'array') {
    requireProof(a.items.length === b.items.length, 'branch array lengths differ');
    return array(a.items.map((v, i) => choose(c, v, b.items[i])));
  }
  requireProof(a.t && b.t, 'cannot branch on opaque handles');
  const scale = Math.max(a.scale ?? 1, b.scale ?? 1);
  if (scale > 1) {
    const x = rescale(a, scale),
      y = rescale(b, scale);
    return { ...choose(c, x, y), scale };
  }
  if (a.t === b.t) return a;
  if (c === 'True') return a;
  if (c === 'False') return b;
  const t = '(if ' + c + ' then ' + a.t + ' else ' + b.t + ')';
  requireProof(t.length < 100000, 'term too large');
  return a.kind === 'number' ? integer(t, Math.min(a.lo, b.lo), Math.max(a.hi, b.hi)) : { kind: a.kind, t };
}
export function at(v, index, check) {
  requireProof(v.kind === 'array' && v.items.length, 'expected non-empty tuple or bounded array');
  requireProof(!index.scale, 'fractional index');
  const i = expect(index, 'number');
  check('(0 ≤ ' + i + ' ∧ ' + i + ' < ' + v.items.length + ')');
  if (index.lo === index.hi && v.items[index.lo]) return v.items[index.lo];
  return v.items.reduceRight((rest, x, j) => choose('(' + i + ' = ' + j + ')', x, rest));
}
// Scaling is done in Lean Int. A result used as a JS number must also
// pass the safe-numerator check. Comparisons do not round either operand.
function rescale(value, scale) {
  const factor = scale / (value.scale ?? 1);
  const lo = value.lo * factor,
    hi = value.hi * factor;
  const t = factor === 1 ? value.t : '(' + value.t + ' * (' + factor + ' : Int))';
  return integer(t, lo, hi);
}
export function binary(a, op, b, check, facts) {
  requireProof(a.kind === b.kind && a.t && b.t, 'mixed types or reference comparison');
  if (
    a.kind === 'number' &&
    op === '/' &&
    b.lo === b.hi &&
    !b.scale &&
    b.lo !== 0 &&
    Number.isInteger(Math.log2(Math.abs(b.lo))) &&
    2 ** Math.log2(Math.abs(b.lo)) === Math.abs(b.lo)
  ) {
    const scale = (a.scale ?? 1) * Math.abs(b.lo);
    requireProof(Number.isSafeInteger(scale), 'dyadic denominator too large');
    const v = b.lo < 0 ? integer('(-' + a.t + ')', -a.hi, -a.lo) : a;
    return { ...v, scale: scale === 1 ? undefined : scale };
  }
  if (a.scale || b.scale) {
    requireProof(!['%', '/'].includes(op), 'division or remainder on a fraction');
    const scale = op === '*' ? (a.scale ?? 1) * (b.scale ?? 1) : Math.max(a.scale ?? 1, b.scale ?? 1);
    requireProof(Number.isSafeInteger(scale), 'dyadic denominator too large');
    const x = rescale(a, op === '*' ? (a.scale ?? 1) : scale);
    const y = rescale(b, op === '*' ? (b.scale ?? 1) : scale);
    const value = binary(x, op, y, check, facts);
    return value.kind === 'number' ? { ...value, scale } : value;
  }
  const left = a.t,
    right = b.t;
  if (
    a.kind === 'number' &&
    a.lo === a.hi &&
    b.lo === b.hi &&
    ['<', '>', '<=', '>=', '===', '!=='].includes(op)
  ) {
    const yes = {
      '<': a.lo < b.lo,
      '>': a.lo > b.lo,
      '<=': a.lo <= b.lo,
      '>=': a.lo >= b.lo,
      '===': a.lo === b.lo,
      '!==': a.lo !== b.lo,
    };
    return bool(yes[op] ? 'True' : 'False');
  }
  if (op === '===' || op === '!==') {
    const eq = '(' + left + (a.kind === 'boolean' ? ' ↔ ' : ' = ') + right + ')';
    return bool(op === '===' ? eq : '(¬ ' + eq + ')');
  }
  if (['&&', '||'].includes(op)) {
    expect(a, 'boolean');
    return bool('(' + left + (op === '&&' ? ' ∧ ' : ' ∨ ') + right + ')');
  }
  expect(a, 'number');
  if (['<', '>', '<=', '>='].includes(op))
    return bool('(' + left + ' ' + ({ '<=': '≤', '>=': '≥' }[op] ?? op) + ' ' + right + ')');
  requireProof(['+', '-', '*', '/', '%'].includes(op), 'operator ' + op);
  if (op === '/' || op === '%') {
    check('(' + right + ' ≠ 0)');
    if (op === '/') check('(' + left + ' % ' + right + ' = 0)');
    if (op === '%') return integer('(Business.remainder ' + left + ' ' + right + ')');
  }
  const term = '(' + left + ' ' + op + ' ' + right + ')';
  requireProof(term.length < 100000, 'term too large');
  check('(-' + max + ' ≤ ' + term + ' ∧ ' + term + ' ≤ ' + max + ')');
  if (op === '/') return integer(term);
  if (op === '*' && a.lo !== a.hi && b.lo !== b.hi) {
    facts.add(
      'Business.product ' +
        left +
        ' ' +
        right +
        ' ' +
        [a.lo, a.hi, b.lo, b.hi].map((n) => '(' + n + ')').join(' '),
    );
  }
  const calc = (x, y) => (op === '+' ? x + y : op === '-' ? x - y : x * y);
  const ends = [calc(a.lo, b.lo), calc(a.hi, b.lo), calc(a.lo, b.hi), calc(a.hi, b.hi)];
  if (!ends.every(Number.isSafeInteger)) return integer(term);
  const lo = Math.min(...ends),
    hi = Math.max(...ends);
  return lo === hi ? literal(lo) : integer(term, lo, hi);
}

export function flatten(v) {
  if (v.kind === 'record') return [...v.fields.values()].flatMap(flatten);
  if (v.kind === 'array') return v.items.flatMap(flatten);
  requireProof(v.t, 'opaque value escaped');
  return [v];
}
export function pack(values) {
  requireProof(values.length, 'empty product');
  return values.length === 1 ? values[0] : '(' + values.join(', ') + ')';
}
export function projection(name, i, n) {
  return name + '.2'.repeat(i) + (i + 1 === n ? '' : '.1');
}
export const leanType = (v) => (v.kind === 'boolean' ? 'Bool' : 'Int');
export const leanValue = (v) => (v.kind === 'boolean' ? '(decide ' + v.t + ')' : v.t);
export function conform(v, shape) {
  requireProof(v.kind === shape.kind && !v.scale, 'state type changed or fractional state');
  if (shape.kind === 'record') {
    requireProof(v.fields.size === shape.fields.size, 'state shape changed');
    return record([...shape.fields].map(([k, f]) => [k, conform(field(v, k), f)]));
  }
  if (shape.kind === 'array') {
    requireProof(shape.items.length === v.items.length, 'state array length changed');
    return array(shape.items.map((x, i) => conform(v.items[i], x)));
  }
  return v;
}
