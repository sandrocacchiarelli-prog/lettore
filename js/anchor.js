// Ritrovare un passo in un altro testo (nuova versione del libro o manoscritto Word),
// e trovare i paragrafi cambiati fra due versioni.

export const norm = s => String(s || '').replace(/\s+/g, ' ').trim();

// Testo di più unità (capitoli o paragrafi) con gli spazi compattati,
// e per ogni carattere la sua posizione originale [unità, carattere].
export function haystack(units) {
  let text = '';
  const map = [];
  let space = true;
  units.forEach((u, ui) => {
    for (let i = 0; i <= u.length; i++) {
      const ch = i < u.length ? u[i] : ' ';
      if (/\s/.test(ch)) { if (!space) { text += ' '; map.push([ui, i]); space = true; } }
      else { text += ch; map.push([ui, i]); space = false; }
    }
  });
  return { text, map, units };
}

// Contesto di un passo nel testo di partenza: il passo, quello che c'è prima e dopo,
// e dove sta in proporzione al libro.
export function anchorOf(units, u, a, b) {
  const before = units.slice(0, u).reduce((n, x) => n + x.length, 0);
  const total = units.reduce((n, x) => n + x.length, 0) || 1;
  const t = units[u] || '';
  return {
    text: norm(t.slice(a, b)),
    pre: norm(t.slice(Math.max(0, a - 80), a)).slice(-60),
    post: norm(t.slice(b, b + 80)).slice(0, 60),
    frac: (before + a) / total
  };
}

function common(a, b, back) {
  let n = 0;
  if (back) while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  else while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}
function all(h, needle, cap = 400) {
  const out = [];
  if (!needle) return out;
  let i = h.text.indexOf(needle);
  while (i >= 0 && out.length < cap) { out.push(i); i = h.text.indexOf(needle, i + 1); }
  return out;
}
function best(h, cands, len, anc) {
  let top = null;
  for (const i of cands) {
    const ctx = common(anc.pre, h.text.slice(Math.max(0, i - 60), i).trimEnd(), true)
      + common(anc.post, h.text.slice(i + len, i + len + 61).trimStart(), false);
    const score = ctx - 300 * Math.abs(i / (h.text.length || 1) - anc.frac);
    if (!top || score > top.score) top = { i, len, score };
  }
  return top;
}
const toRaw = (h, i, len) => {
  const s = h.map[i], e = h.map[i + len - 1];
  return { u1: s[0], o1: s[1], u2: e[0], o2: e[1] + 1 };
};

// Cerca il passo: prima intero, poi (se il testo è stato ritoccato) per l'inizio e la fine.
export function locate(h, anc) {
  const t = anc.text;
  if (!t) return null;
  let hit = best(h, all(h, t), t.length, anc);
  if (hit) return toRaw(h, hit.i, hit.len);
  if (t.length >= 40) {
    const head = t.slice(0, 25), tail = t.slice(-25);
    const heads = all(h, head), tails = all(h, tail);
    let top = null;
    for (const i of heads) for (const j of tails) {
      const len = j + tail.length - i;
      if (len < t.length * 0.5 || len > t.length * 1.6) continue;
      const c = best(h, [i], len, anc);
      if (!top || c.score > top.score) top = c;
    }
    if (top) return toRaw(h, top.i, top.len);
  }
  return null;
}

// Paragrafi di un capitolo EPUB, con la posizione nel testo del capitolo.
const BLOCK = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,dd,dt,figcaption,pre,td,th';
export function blocksOf(body) {
  const doc = body.ownerDocument;
  const w = doc.createTreeWalker(body, 4 /* SHOW_TEXT */);
  const map = new Map();
  let pos = 0, n;
  while ((n = w.nextNode())) {
    const el = n.parentNode?.closest?.(BLOCK);
    if (el) {
      const b = map.get(el);
      if (b) { b.b = pos + n.data.length; b.raw += n.data; }
      else map.set(el, { a: pos, b: pos + n.data.length, raw: n.data });
    }
    pos += n.data.length;
  }
  return [...map.values()].map(x => ({ a: x.a, b: x.b, text: norm(x.raw) })).filter(x => x.text);
}

// Confronto fra versioni: i paragrafi della nuova che non c'erano nella vecchia
// (nuovi o ritoccati) e quanti paragrafi della vecchia sono spariti.
export function diffBlocks(oldChapters, newChapters) {
  const count = new Map();
  for (const ch of oldChapters) for (const b of ch) count.set(b.text, (count.get(b.text) || 0) + 1);
  const list = [];
  newChapters.forEach((ch, s) => {
    for (const b of ch) {
      const c = count.get(b.text) || 0;
      if (c > 0) count.set(b.text, c - 1);
      else list.push({ s, a: b.a, b: b.b, t: b.text.slice(0, 140) });
    }
  });
  let removed = 0;
  for (const c of count.values()) removed += c;
  return { list, removed };
}
