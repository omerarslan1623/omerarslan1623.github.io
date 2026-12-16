// Sanal Deney Masası: sadeleştirme makinesi
// Boole ifadesini ya da minterm listesini okur, Quine–McCluskey yöntemiyle asal implikantları ve
// esas asal implikantları bulur, en sade çarpımlar toplamını (SOP) ve toplamlar çarpımını (POS) verir,
// AB·C + AB·C′ = AB(C + C′) = AB gibi birleştirme adımlarını çıkarır. Karnaugh diyagramı bilgisi de döner.

const NOT = "'’′";

// ---------- ifade okuma ----------
// Desteklenen yazımlar: A B C… (tek harf değişken), A' A’ A′ !A ¬A (değil), AB A·B A*B A.B A&B (ve),
// A+B A|B (veya), A⊕B A^B (özel veya), parantez, 0 ve 1.
function tokenize(s) {
  const t = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (/\s/.test(ch)) continue;
    if (/[A-Za-z]/.test(ch)) t.push({ k: 'v', v: ch.toUpperCase() });
    else if (ch === '0' || ch === '1') t.push({ k: 'c', v: ch === '1' });
    else if (NOT.includes(ch)) t.push({ k: "'" });
    else if (ch === '!' || ch === '¬' || ch === '~') t.push({ k: '!' });
    else if ('+|∨'.includes(ch)) t.push({ k: '+' });
    else if ('⊕^'.includes(ch)) t.push({ k: '^' });
    else if ('·*.&∧'.includes(ch)) t.push({ k: '*' });
    else if (ch === '(' || ch === '[') t.push({ k: '(' });
    else if (ch === ')' || ch === ']') t.push({ k: ')' });
    else throw new Error(tx`“${ch}” işaretini tanımadım`);
  }
  return t;
}
// dilbilgisi: or := xor ('+' xor)* ; xor := and ('^' and)* ; and := unary (('*')? unary)* ; unary := '!' unary | atom "'"*
function parse(tokens) {
  let i = 0;
  const peek = () => tokens[i], eat = (k) => (tokens[i] && tokens[i].k === k ? tokens[i++] : null);
  function or() { let a = xor(); while (eat('+')) { const b = xor(); a = { op: '+', a, b }; } return a; }
  function xor() { let a = and(); while (eat('^')) { const b = and(); a = { op: '^', a, b }; } return a; }
  function and() {
    let a = unary();
    for (;;) {
      if (eat('*')) { a = { op: '*', a, b: unary() }; continue; }
      const p = peek();
      if (p && (p.k === 'v' || p.k === 'c' || p.k === '(' || p.k === '!')) { a = { op: '*', a, b: unary() }; continue; }
      return a;
    }
  }
  function unary() {
    if (eat('!')) return { op: '!', a: unary() };
    let a = atom();
    while (eat("'")) a = { op: '!', a };
    return a;
  }
  function atom() {
    const p = tokens[i++];
    if (!p) throw new Error(tx('İfade yarım kalmış'));
    if (p.k === 'v') return { op: 'v', v: p.v };
    if (p.k === 'c') return { op: 'c', v: p.v };
    if (p.k === '(') { const e = or(); if (!eat(')')) throw new Error(tx('Kapanmayan parantez var')); return e; }
    throw new Error(tx('İfadede beklenmeyen bir işaret var'));
  }
  const e = or();
  if (i < tokens.length) throw new Error(tokens[i].k === ')' ? tx('Fazladan kapanan parantez var') : tx('İfadenin bir kısmını okuyamadım'));
  return e;
}
function varsOf(e, set = new Set()) {
  if (e.op === 'v') set.add(e.v);
  if (e.a) varsOf(e.a, set);
  if (e.b) varsOf(e.b, set);
  return set;
}
function evalE(e, env) {
  switch (e.op) {
    case 'v': return env[e.v];
    case 'c': return e.v;
    case '!': return !evalE(e.a, env);
    case '*': return evalE(e.a, env) && evalE(e.b, env);
    case '+': return evalE(e.a, env) || evalE(e.b, env);
    case '^': return evalE(e.a, env) !== evalE(e.b, env);
  }
}
const nums = (s) => (s.match(/\d+/g) || []).map(Number);

// Girdi: fonksiyon metni ve (isteğe bağlı) önemsiz durumlar metni.
// "F = AB + C'" , "Σm(1,3,5) + d(2)", "m(1,3,5)" , "1,3,5" hepsi olur. nvars minterm girişinde değişken sayısıdır (boşsa en büyük mintermden bulunur).
export function readInput(fnText, dcText = '', nvars = 0) {
  let s = String(fnText || '').trim().replace(/^[A-Za-z]\s*(\([^)]*\))?\s*=/, '').trim();
  if (!s) throw new Error(tx('Önce bir fonksiyon yaz'));
  let dc = nums(dcText || '');
  const dm = s.match(/(^|\+)\s*d\s*\(([\d,\s]*)\)/);
  if (dm) { dc = dc.concat(nums(dm[2])); s = s.replace(dm[0], ''); }
  const isList = /^(Σ|∑|sum)?\s*m\s*\([\d,\s]*\)$/i.test(s.trim()) || /^\d[\d,\s]*$/.test(s.trim()) && s.includes(',');
  if (isList) {
    const ms = nums(s);
    const top = Math.max(0, ...ms, ...dc);
    const n = nvars || Math.max(2, Math.ceil(Math.log2(top + 1)));
    if (n > 6) throw new Error(tx('En fazla 6 değişken destekleniyor'));
    if (top >= 1 << n) throw new Error(tx`${n} değişkenle en büyük minterm ${(1 << n) - 1} olabilir`);
    const vars = 'ABCDEF'.slice(0, n).split('');
    return { vars, ones: [...new Set(ms)].sort((a, b) => a - b), dc: [...new Set(dc)].filter((x) => !ms.includes(x)).sort((a, b) => a - b), from: 'list' };
  }
  const e = parse(tokenize(s));
  const vars = [...varsOf(e)].sort();
  if (!vars.length) throw new Error(tx('İfadede değişken yok'));
  if (vars.length > 6) throw new Error(tx`En fazla 6 değişken destekleniyor (${vars.join(', ')})`);
  const n = vars.length, ones = [];
  for (let m = 0; m < 1 << n; m++) {
    const env = {};
    vars.forEach((v, i) => { env[v] = !!(m >> (n - 1 - i) & 1); });
    if (evalE(e, env) && !dc.includes(m)) ones.push(m);
  }
  dc = [...new Set(dc)].filter((x) => x < 1 << n && !ones.includes(x));
  return { vars, ones, dc, from: 'expr' };
}

// ---------- Quine–McCluskey ----------
const bits = (m, n) => m.toString(2).padStart(n, '0');
const ones1 = (p) => [...p].filter((c) => c === '1').length;
function merge(a, b) {
  let d = -1;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { if (d >= 0 || a[i] === '-' || b[i] === '-') return null; d = i; }
  return d < 0 ? null : a.slice(0, d) + '-' + a.slice(d + 1);
}
const covers = (p, m, n) => { const s = bits(m, n); for (let i = 0; i < n; i++) if (p[i] !== '-' && p[i] !== s[i]) return false; return true; };

function primes(terms, n) {
  let cur = [...new Set(terms.map((m) => bits(m, n)))];
  const from = {}; // birleşen terim -> [sol, sağ]
  const all = [];
  while (cur.length) {
    const used = new Set(), next = new Set();
    for (let i = 0; i < cur.length; i++) for (let j = i + 1; j < cur.length; j++) {
      if (Math.abs(ones1(cur[i]) - ones1(cur[j])) !== 1) continue;
      const m = merge(cur[i], cur[j]);
      if (m) { used.add(cur[i]); used.add(cur[j]); next.add(m); if (!from[m]) from[m] = [cur[i], cur[j]]; }
    }
    cur.forEach((t) => { if (!used.has(t)) all.push(t); });
    cur = [...next];
  }
  return { primes: [...new Set(all)], from };
}
const lits = (p) => [...p].filter((c) => c !== '-').length;

function cover(pis, need, n) {
  // esas asal implikantlar: bir mintermi tek başına kapsayanlar
  const ess = new Set();
  for (const m of need) { const c = pis.filter((p) => covers(p, m, n)); if (c.length === 1) ess.add(c[0]); }
  let left = need.filter((m) => ![...ess].some((p) => covers(p, m, n)));
  const rest = pis.filter((p) => !ess.has(p) && left.some((m) => covers(p, m, n)));
  let pick = [];
  if (left.length) {
    // en az terim, eşitlikte en az harf: küçükse hepsini dene, büyükse açgözlü seç
    if (rest.length <= 18) {
      let best = null;
      for (let mask = 1; mask < 1 << rest.length; mask++) {
        const set = rest.filter((_, i) => mask >> i & 1);
        if (best && set.length > best.length) continue;
        if (!left.every((m) => set.some((p) => covers(p, m, n)))) continue;
        const cost = set.reduce((s, p) => s + lits(p), 0);
        if (!best || set.length < best.length || cost < best.cost) { best = set; best.cost = cost; }
      }
      pick = best || [];
    } else {
      while (left.length) {
        rest.sort((a, b) => left.filter((m) => covers(b, m, n)).length - left.filter((m) => covers(a, m, n)).length || lits(a) - lits(b));
        const p = rest.shift(); pick.push(p);
        left = left.filter((m) => !covers(p, m, n));
      }
    }
  }
  return { ess: [...ess], pick };
}

// ---------- yazdırma ----------
export function termText(p, vars, kind = 'sop') {
  const out = [];
  [...p].forEach((c, i) => {
    if (c === '-') return;
    if (kind === 'sop') out.push(vars[i] + (c === '0' ? '′' : ''));
    else out.push(vars[i] + (c === '1' ? '′' : '')); // POS: sıfırların implikantı, tümleyerek toplam terim
  });
  if (kind === 'sop') return out.length ? out.join('') : '1';
  return out.length ? (out.length > 1 ? '(' + out.join(' + ') + ')' : out[0]) : '0';
}
const order = (a, b) => a.localeCompare(b);

// AB′C + ABC = AC(B′ + B) = AC gibi birleştirme adımları
function steps(chosen, from, vars) {
  const seen = new Set(), out = [];
  const walk = (t) => {
    if (seen.has(t) || !from[t]) return;
    seen.add(t);
    const [a, b] = from[t];
    walk(a); walk(b);
    const d = [...t].findIndex((c, i) => c === '-' && a[i] !== '-');
    const v = vars[d];
    const common = termText(t, vars);
    out.push({
      a: termText(a, vars), b: termText(b, vars), common: common === '1' ? '' : common,
      pair: `${v}′ + ${v}`, res: common,
    });
  };
  chosen.forEach(walk);
  return out;
}

export function simplify(fnText, dcText = '', nvars = 0) {
  const inp = readInput(fnText, dcText, nvars);
  const { vars, ones, dc } = inp, n = vars.length, N = 1 << n;
  const zeros = [];
  for (let m = 0; m < N; m++) if (!ones.includes(m) && !dc.includes(m)) zeros.push(m);
  const r = { vars, ones, dc, zeros, n };
  // SOP
  if (!ones.length) { r.sop = '0'; r.pis = []; r.ess = []; r.chosen = []; r.steps = []; }
  else if (!zeros.length) { r.sop = '1'; r.pis = ['-'.repeat(n)]; r.ess = r.pis; r.chosen = r.pis; r.steps = []; }
  else {
    const q = primes([...ones, ...dc], n);
    const pis = q.primes.filter((p) => ones.some((m) => covers(p, m, n))).sort((a, b) => lits(a) - lits(b) || order(a, b));
    const c = cover(pis, ones, n);
    r.pis = pis; r.ess = c.ess; r.chosen = [...c.ess, ...c.pick].sort((a, b) => lits(a) - lits(b) || order(b, a));
    r.sop = r.chosen.map((p) => termText(p, vars)).join(' + ');
    r.steps = steps(r.chosen, q.from, vars);
  }
  // POS (sıfırlar üzerinden)
  r.posPis = []; r.posEss = []; r.posTerms = [];
  if (!zeros.length) r.pos = '1';
  else if (!ones.length) { r.pos = '0'; r.posPis = ['-'.repeat(n)]; r.posEss = r.posPis; r.posTerms = r.posPis; }
  else {
    const q = primes([...zeros, ...dc], n);
    const pis = q.primes.filter((p) => zeros.some((m) => covers(p, m, n)));
    const c = cover(pis, zeros, n);
    r.posPis = pis.sort((a, b) => lits(a) - lits(b) || order(a, b)); r.posEss = c.ess;
    r.posTerms = [...c.ess, ...c.pick].sort((a, b) => lits(a) - lits(b) || order(b, a));
    r.pos = r.posTerms.map((p) => termText(p, vars, 'pos')).join('');
  }
  r.cost = { terms: r.chosen.length, lits: r.chosen.reduce((s, p) => s + lits(p), 0) };
  r.covers = (p, m) => covers(p, m, n);
  r.text = (p) => termText(p, vars);
  return r;
}

// ---------- Karnaugh diyagramı yerleşimi (2–4 değişken) ----------
const GRAY = { 1: [0, 1], 2: [0, 1, 3, 2] };
export function kmapLayout(n) {
  if (n < 2 || n > 4) return null;
  const rb = n === 2 ? 1 : n === 3 ? 1 : 2, cb = n - rb;
  const rows = GRAY[rb], cols = GRAY[cb];
  return {
    rb, cb, rows, cols,
    cell: (ri, ci) => (rows[ri] << cb) | cols[ci],
    rowLabel: (ri) => bits(rows[ri], rb), colLabel: (ci) => bits(cols[ci], cb),
  };
}
// bir implikantın diyagramda kapladığı satır ve sütunlar, sarmalı da hesaba katarak bitişik parçalara bölünmüş
export function kmapRuns(p, n) {
  const L = kmapLayout(n);
  if (!L) return [];
  const rp = p.slice(0, L.rb), cp = p.slice(L.rb);
  const match = (pat, v, nb) => { const s = bits(v, nb); for (let i = 0; i < nb; i++) if (pat[i] !== '-' && pat[i] !== s[i]) return false; return true; };
  const idx = (arr, pat, nb) => arr.map((v, i) => (match(pat, v, nb) ? i : -1)).filter((i) => i >= 0);
  const runsOf = (list, len) => {
    if (list.length === len) return [[0, len - 1]];
    const runs = [];
    let s = list[0], prev = list[0];
    for (let k = 1; k < list.length; k++) { if (list[k] !== prev + 1) { runs.push([s, prev]); s = list[k]; } prev = list[k]; }
    runs.push([s, prev]);
    return runs;
  };
  const R = runsOf(idx(L.rows, rp, L.rb), L.rows.length), C = runsOf(idx(L.cols, cp, L.cb), L.cols.length);
  const out = [];
  R.forEach(([r0, r1]) => C.forEach(([c0, c1]) => out.push({ r0, r1, c0, c1 })));
  return out;
}
