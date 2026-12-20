// Motore di lettura: impagina un capitolo in colonne dentro un iframe e lo sfoglia.
// Le posizioni sono (capitolo, carattere): restano valide se cambi carattere o schermo.

export const FONTS = {
  serif: 'Georgia, "Noto Serif", "Droid Serif", "Times New Roman", serif',
  palatino: '"Palatino Linotype", "Book Antiqua", Palatino, "Noto Serif", serif',
  sans: 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif',
  leggibile: 'Verdana, "Atkinson Hyperlegible", Tahoma, "Noto Sans", sans-serif'
};
const MARGINS = { s: 14, m: 28, l: 52 };
const THEME_FG = { bianco: '#1a1a1a', seppia: '#4a3b2c', notte: '#cfcbc4', nero: '#b9b5ae' };
const HL = { g: 'rgba(255,208,0,.42)', v: 'rgba(80,200,90,.33)', a: 'rgba(60,160,255,.3)', r: 'rgba(255,90,150,.3)' };

const caretAt = (doc, x, y) => {
  if (doc.caretRangeFromPoint) return doc.caretRangeFromPoint(x, y);
  const p = doc.caretPositionFromPoint?.(x, y);
  if (!p) return null;
  const r = doc.createRange(); r.setStart(p.offsetNode, p.offset); return r;
};

export class Reader {
  constructor(opts) {
    Object.assign(this, opts); // wrap, frame, stage, ghost, curl, settings, onPage, onTap, onSelect, onMarkTap, onLink, onEdge
    this.spine = -1; this.page = 0; this.pages = 1; this.x = 0;
    this.highlights = []; this.nodes = []; this.loadSeq = 0; this.ver = 0;
    this.ro = new ResizeObserver(() => { clearTimeout(this.rt); this.rt = setTimeout(() => this.relayout(), 160); });
  }
  get turnStyle() { return this.settings.turn || 'piega'; }

  async open(book, pos, highlights) {
    this.book = book; this.highlights = highlights || [];
    await this.initFrame();
    this.ro.observe(this.wrap);
    const s = pos && pos.s < book.spine.length ? pos.s : 0;
    await this.display(s, pos ? { c: pos.c } : { page: 0 }, false);
  }

  close() { this.ro.disconnect(); this.spine = -1; this.book = null; }

  initFrame() {
    if (this.doc) return Promise.resolve();
    const load = f => new Promise(res => {
      f.onload = () => {
        const d = f.contentDocument;
        d.documentElement.lang = 'it';
        const bs = d.createElement('style'), us = d.createElement('style');
        d.head.append(bs, us);
        res({ doc: d, win: f.contentWindow, bookStyle: bs, userStyle: us });
      };
      f.srcdoc = '<!DOCTYPE html><html lang="it"><head><meta charset="utf-8"></head><body></body></html>';
    });
    return Promise.all([load(this.frame), this.ghost ? load(this.ghost.frame) : null]).then(([m, g]) => {
      this.doc = m.doc; this.win = m.win; this.bookStyle = m.bookStyle; this.userStyle = m.userStyle;
      if (g) Object.assign(this.ghost, g, { ver: -1 });
      this.bind();
    });
  }

  // copia della pagina usata dalla piega: stesso capitolo, stessi stili
  syncGhost() {
    const g = this.ghost;
    if (!g?.doc || g.ver === this.ver) return;
    g.bookStyle.textContent = this.bookStyle.textContent;
    g.userStyle.textContent = this.userStyle.textContent;
    g.doc.body.className = this.doc.body.className;
    g.doc.body.innerHTML = this.doc.body.innerHTML;
    g.wrap.style.cssText = this.wrap.style.cssText;
    g.ver = this.ver;
  }
  showGhost(x) {
    const g = this.ghost;
    this.syncGhost();
    const b = g.doc.body;
    b.style.transition = 'none'; b.style.transform = `translateX(${-x}px)`;
    g.head.innerHTML = this.runHead.innerHTML;
    g.foot.innerHTML = this.runFoot.innerHTML;
    g.ribbon.hidden = this.ribbon.hidden;
    g.sheet.hidden = false;
  }

  // ---------- caricamento e impaginazione ----------
  async display(s, target = { page: 0 }, fade = true) {
    const seq = ++this.loadSeq;
    if (s !== this.spine) {
      if (fade) { this.frame.classList.add('fade'); await new Promise(r => setTimeout(r, 120)); }
      const ch = await this.book.chapter(s);
      if (seq !== this.loadSeq) return;
      const d = this.doc;
      this.bookStyle.textContent = ch.css;
      d.body.className = ch.bodyClass;
      d.body.replaceChildren(...[...ch.body.childNodes].map(n => d.importNode(n, true)));
      this.spine = s; this.ver++;
      this.applyCss();
      this.paintHighlights();
      this.paintChanges();
      await Promise.all([...d.images].map(i => i.decode?.().catch(() => {})));
      if (d.fonts) await d.fonts.ready;
    }
    this.measure();
    let p = 0;
    if (target.page === 'end') p = this.pages - 1;
    else if (typeof target.page === 'number') p = target.page;
    else if (target.c != null) { p = this.pageForOffset(target.c); this.goPage(p, false, true); this.anchor = target.c; this.frame.classList.remove('fade'); return; }
    else if (target.frag) {
      const el = this.doc.getElementById(target.frag);
      if (el) p = this.pageForX(el.getBoundingClientRect().left + this.x);
    }
    this.goPage(p, false);
    this.frame.classList.remove('fade');
  }

  cols() {
    const c = this.settings.columns;
    if (c === 1 || c === 2) return c;
    const w = this.wrap.parentElement.clientWidth, h = this.wrap.parentElement.clientHeight;
    return (w >= 760 && w >= h * 0.95) ? 2 : 1;
  }

  geometry() {
    const st = this.wrap.parentElement;
    const W0 = st.clientWidth, H0 = st.clientHeight;
    const n = this.cols();
    let side = MARGINS[this.settings.margin] ?? 28;
    if (W0 > 1100 && n === 1) side = Math.max(side, Math.round((W0 - 760) / 2)); // righe non troppo lunghe sul PC
    if (n === 2 && W0 > 1500) side = Math.max(side, Math.round((W0 - 1400) / 2));
    const top = 34, bottom = 36;
    Object.assign(this.wrap.style, { left: side + 'px', right: side + 'px', top: `calc(${top}px + env(safe-area-inset-top, 0px))`, bottom: `calc(${bottom}px + env(safe-area-inset-bottom, 0px))` });
    st.style.setProperty('--side', side + 'px');
    const W = Math.floor(this.wrap.clientWidth), H = Math.floor(this.wrap.clientHeight);
    const gap = n === 2 ? Math.max(40, side * 2) : side * 2;
    return { n, W, H, gap };
  }

  applyCss() {
    const s = this.settings;
    this.ver++;
    const g = this.geom = this.geometry();
    this.stride = g.W + g.gap;
    const fg = THEME_FG[s.theme] || '#1a1a1a';
    this.userStyle.textContent = `
html{overflow:hidden!important;height:${g.H}px!important;margin:0!important;padding:0!important;background:transparent!important}
body{margin:0!important;padding:0!important;box-sizing:border-box!important;width:${g.W}px!important;height:${g.H}px!important;max-width:none!important;max-height:none!important;
 column-count:${g.n}!important;column-gap:${g.gap}px!important;column-fill:auto!important;column-width:auto!important;
 font-size:${s.fontSize}px!important;line-height:${s.lineHeight}!important;font-family:${FONTS[s.font] || FONTS.serif}!important;
 color:${fg}!important;background:transparent!important;-webkit-text-size-adjust:none;text-size-adjust:none;overflow-wrap:break-word;
 widows:2;orphans:2;will-change:transform;transform:translateX(${-this.x}px)}
body *{font-family:inherit}
p,div,li,blockquote,span,em,i,b,strong{line-height:inherit!important;color:inherit!important}
p{text-align:${s.justify ? 'justify' : 'start'}}
${s.justify ? '' : 'p.c{text-align:center}p.r{text-align:right}'}
h1,h2,h3,h4{color:inherit!important;break-after:avoid}
img,svg,video{max-width:100%!important;max-height:${g.H - 8}px!important;height:auto;object-fit:contain;break-inside:avoid}
a{color:inherit;text-decoration-color:rgba(127,127,127,.5)}
mark.hl{color:inherit!important;padding:0;border-radius:2px}
${Object.entries(HL).map(([k, v]) => `mark.hl-${k}{background:${v}}`).join('')}
.cambiato{box-shadow:inset 3px 0 0 rgba(214,120,20,.7);padding-left:9px!important}
mark.hl.has-note{text-decoration:underline dotted;text-decoration-thickness:2px;text-underline-offset:3px}
::highlight(voce){background-color:rgba(70,140,255,.24)}
::selection{background:rgba(70,140,255,.35)}`;
  }

  measure() {
    const b = this.doc.body;
    b.style.transition = 'none';
    b.style.transform = 'none';
    // fine del contenuto: ultimo testo visibile o ultimo elemento (es. immagine)
    let right = 0;
    const r = this.doc.createRange();
    for (let i = this.nodes.length - 1; i >= 0 && i >= this.nodes.length - 50; i--) {
      const n = this.nodes[i].node;
      if (!/\S/.test(n.data)) continue;
      r.selectNodeContents(n);
      const rects = r.getClientRects();
      if (rects.length) { right = rects[rects.length - 1].right; break; }
    }
    const lastEl = b.lastElementChild;
    if (lastEl) { const rr = lastEl.getBoundingClientRect(); if (rr.width && rr.height) right = Math.max(right, rr.right); }
    this.pages = Math.max(1, Math.floor((Math.max(right, 1) - 1) / this.stride) + 1);
    b.style.transform = `translateX(${-this.x}px)`;
  }

  relayout() {
    if (!this.book || this.spine < 0) return;
    const c = this.anchor ?? this.firstOffset(this.page);
    this.applyCss();
    this.measure();
    this.goPage(this.pageForOffset(c), false, true);
  }

  // ---------- sfoglio ----------
  setX(x, anim) {
    this.x = x;
    const b = this.doc.body;
    b.style.transition = anim ? 'transform 260ms cubic-bezier(.2,.75,.25,1)' : 'none';
    b.style.transform = `translateX(${-x}px)`;
  }
  // keepAnchor: cambio di impaginazione (carattere, schermo): si resta sul punto esatto di prima
  goPage(p, anim = this.turnStyle === 'scorri', keepAnchor = false) {
    p = Math.max(0, Math.min(this.pages - 1, p));
    this.page = p;
    this.setX(p * this.stride, anim);
    if (!keepAnchor) this.anchor = null;
    clearTimeout(this.pt);
    this.pt = setTimeout(() => this.emitPage(), anim ? 280 : 0);
  }
  emitPage() {
    if (!this.book) return;
    const first = this.firstOffset(this.page);
    if (this.anchor == null) this.anchor = first;
    const c = this.anchor;
    const end = this.page < this.pages - 1 ? this.firstOffset(this.page + 1) : Infinity;
    this.onPage?.({ s: this.spine, c, first, end, page: this.page, pages: this.pages });
    // prepara in anticipo la copia per la prossima piega
    if (this.ghost && this.turnStyle === 'piega') { clearTimeout(this.gt); this.gt = setTimeout(() => { if (!this.turning) this.syncGhost(); }, 350); }
  }
  canNext() { return this.page < this.pages - 1 || this.spine < this.book.spine.length - 1; }
  canPrev() { return this.page > 0 || this.spine > 0; }
  async next() {
    if (this.turnStyle === 'piega' && this.curl) return this.curlTurn('next');
    if (this.page < this.pages - 1) return this.goPage(this.page + 1);
    if (this.spine < this.book.spine.length - 1) return this.display(this.spine + 1, { page: 0 });
    this.goPage(this.page); this.onEdge?.('end');
  }
  async prev() {
    if (this.turnStyle === 'piega' && this.curl) return this.curlTurn('prev');
    if (this.page > 0) return this.goPage(this.page - 1);
    if (this.spine > 0) return this.display(this.spine - 1, { page: 'end' });
    this.goPage(0); this.onEdge?.('start');
  }

  // ---------- pagina che si piega ----------
  // avanti: la copia della pagina attuale sta sopra e si piega via, sotto c'è già la pagina dopo.
  // indietro: la pagina prima arriva ripiegata da sinistra e si distende sopra la copia di quella attuale.
  async curlBegin(dir, C) {
    this.turning = true;
    this.turnFrom = { s: this.spine, page: this.page };
    this.showGhost(this.x);
    const sheet = this.ghost.sheet;
    if (dir === 'next') {
      this.curl.begin({ moving: sheet, below: this.stage, C });
      if (this.page < this.pages - 1) this.goPage(this.page + 1, false);
      else await this.display(this.spine + 1, { page: 0 }, false);
    } else {
      this.curl.begin({ moving: this.stage, below: sheet, C, startFolded: true });
      if (this.page > 0) this.goPage(this.page - 1, false);
      else await this.display(this.spine - 1, { page: 'end' }, false);
    }
  }
  async curlEnd(dir, commit) {
    if (!commit) {
      // pagina rimessa giù: si torna dove si era, sotto la copia
      const f = this.turnFrom;
      if (f.s !== this.spine) await this.display(f.s, { page: f.page }, false); else this.goPage(f.page, false);
    }
    this.curl.end();
    this.ghost.sheet.hidden = true;
    this.turning = false;
    const q = this.queued; this.queued = null;
    if (q) this[q]();
  }
  async curlTurn(dir) {
    if (this.turning) { this.queued = dir; this.curl.finishNow(); return; }
    if (dir === 'next' ? !this.canNext() : !this.canPrev()) { this.onEdge?.(dir === 'next' ? 'end' : 'start'); return; }
    const W = this.stage.clientWidth, H = this.stage.clientHeight;
    const C = { x: W, y: H };
    await this.curlBegin(dir, C);
    const lift = H * 0.16;
    if (dir === 'next') await this.curl.run(this.curl.endPoint(), 520, undefined, lift);
    else await this.curl.run(C, 520, undefined, lift);
    await this.curlEnd(dir, true);
  }
  goTo(s, target) { return this.display(s, target); }

  // ---------- testo e posizioni ----------
  collectNodes() {
    const w = this.doc.createTreeWalker(this.doc.body, NodeFilter.SHOW_TEXT);
    const out = []; let pos = 0, n;
    while ((n = w.nextNode())) { out.push({ node: n, start: pos }); pos += n.data.length; }
    this.nodes = out; this.total = pos;
  }
  nodeIndexAt(off) {
    const a = this.nodes; let lo = 0, hi = a.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (a[mid].start <= off) lo = mid; else hi = mid - 1; }
    return lo;
  }
  // rettangolo del carattere all'offset (salta spazi tra blocchi senza area)
  rectAt(off) {
    if (!this.nodes.length) return null;
    off = Math.max(0, Math.min(off, this.total - 1));
    let i = this.nodeIndexAt(off);
    const r = this.doc.createRange();
    for (let k = 0; i < this.nodes.length && k < 400; i++, k++) {
      const { node, start } = this.nodes[i];
      const o = Math.max(0, off - start);
      if (o >= node.data.length) continue;
      if (/\S/.test(node.data.slice(o))) {
        let j = o; while (j < node.data.length && /\s/.test(node.data[j])) j++;
        r.setStart(node, j); r.setEnd(node, j + 1);
        const rect = r.getClientRects()[0];
        if (rect) return rect;
      }
      off = start + node.data.length;
    }
    return null;
  }
  pageForX(absX) { return Math.max(0, Math.min(this.pages - 1, Math.floor((absX + 1) / this.stride))); }
  pageForOffset(off) {
    const rect = this.rectAt(off);
    return rect ? this.pageForX(rect.left + this.x) : (off > 0 ? this.pages - 1 : 0);
  }
  // primo carattere della pagina p (ricerca binaria: le pagine crescono con l'offset)
  firstOffset(p) {
    if (p <= 0 || !this.nodes.length) return 0;
    let lo = 0, hi = this.total;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.pageForOffset(mid) >= p) hi = mid; else lo = mid + 1; }
    return lo;
  }
  offsetOf(container, offset) {
    const r = this.doc.createRange();
    r.setStart(this.doc.body, 0); r.setEnd(container, offset);
    return r.toString().length;
  }
  rangeOf(a, b) {
    if (!this.nodes.length) return null;
    const r = this.doc.createRange();
    const i = this.nodeIndexAt(a), j = this.nodeIndexAt(Math.max(a, b - 1));
    r.setStart(this.nodes[i].node, Math.min(a - this.nodes[i].start, this.nodes[i].node.data.length));
    r.setEnd(this.nodes[j].node, Math.min(b - this.nodes[j].start, this.nodes[j].node.data.length));
    return r;
  }
  textOf(a, b) { return this.rangeOf(a, b)?.toString() || ''; }

  // ---------- passi cambiati rispetto alla versione precedente ----------
  setChanges(list) { this.changes = list || []; if (this.spine >= 0) { const c = this.anchor ?? this.firstOffset(this.page); this.paintChanges(); this.measure(); this.goPage(this.pageForOffset(c), false, true); } }
  paintChanges() {
    this.ver++;
    for (const el of [...this.doc.querySelectorAll('.cambiato')]) el.classList.remove('cambiato');
    if (!this.nodes.length) return;
    for (const c of (this.changes || []).filter(c => c.s === this.spine)) {
      const n = this.nodes[this.nodeIndexAt(c.a)];
      const el = n?.node.parentNode?.closest?.('p,h1,h2,h3,h4,h5,h6,li,blockquote,dd,dt,figcaption,pre,td,th');
      el?.classList.add('cambiato');
    }
  }

  // ---------- evidenziazioni ----------
  setHighlights(list) { this.highlights = list; if (this.spine >= 0) { const c = this.anchor ?? this.firstOffset(this.page); this.paintHighlights(); this.measure(); this.goPage(this.pageForOffset(c), false, true); } }
  paintHighlights() {
    const d = this.doc;
    this.ver++;
    for (const m of [...d.querySelectorAll('mark.hl')]) m.replaceWith(...m.childNodes);
    d.body.normalize();
    this.collectNodes();
    const mine = this.highlights.filter(h => h.s === this.spine && !h.del).sort((x, y) => x.a - y.a);
    for (const h of mine) {
      const parts = this.nodes.filter(n => n.start < h.b && n.start + n.node.data.length > h.a);
      for (const part of parts) {
        let node = part.node;
        const s = Math.max(h.a, part.start) - part.start;
        const e = Math.min(h.b, part.start + node.data.length) - part.start;
        if (!/\S/.test(node.data.slice(s, e))) continue;
        if (node.parentNode?.closest?.('mark.hl')) continue;
        if (s > 0) node = node.splitText(s);
        if (e - s < node.data.length) node.splitText(e - s);
        const m = d.createElement('mark');
        m.className = `hl hl-${h.color || 'g'}${h.note ? ' has-note' : ''}`;
        m.dataset.id = h.id;
        node.replaceWith(m); m.append(node);
      }
      this.collectNodes();
    }
    this.collectNodes();
  }

  // ---------- gesti ----------
  bind() {
    const d = this.doc;
    let t = null;
    // touchmove e touchend arrivano all'elemento toccato anche quando, cambiando capitolo
    // durante il trascinamento, quell'elemento esce dalla pagina: si ascoltano lì.
    let target = null;
    const listen = el => {
      if (target === el) return;
      unlisten();
      target = el;
      el.addEventListener('touchmove', move, { passive: false });
      el.addEventListener('touchend', end);
      el.addEventListener('touchcancel', end);
    };
    const unlisten = () => {
      if (!target) return;
      target.removeEventListener('touchmove', move, { passive: false });
      target.removeEventListener('touchend', end);
      target.removeEventListener('touchcancel', end);
      target = null;
    };
    d.addEventListener('touchstart', e => {
      listen(e.target);
      if (e.touches.length !== 1) { t = null; return; }
      const sel = d.getSelection();
      if (sel && !sel.isCollapsed) { t = null; return; }
      const p = e.touches[0];
      t = { x: p.clientX, y: p.clientY, time: Date.now(), drag: false, dx: 0 };
    }, { passive: true });
    const move = e => {
      if (!t) return;
      const p = e.touches[0];
      const dx = p.clientX - t.x, dy = p.clientY - t.y;
      if (!t.drag) {
        if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.3) t.drag = true;
        else { if (Math.abs(dy) > 14) t = null; return; }
      }
      e.preventDefault();
      t.dx = dx;
      const style = this.turnStyle;
      if (style === 'piega' && this.curl) {
        // la pagina segue il dito
        if (!t.curl) {
          if (this.turning) { this.curl.finishNow(); return; }
          const dir = dx < 0 ? 'next' : 'prev';
          if (dir === 'next' ? !this.canNext() : !this.canPrev()) return;
          const fr = this.frame.getBoundingClientRect();
          const W = this.stage.clientWidth, H = this.stage.clientHeight;
          const y0 = t.y + fr.top;
          const cy = y0 > H * 0.72 ? H : y0 < H * 0.28 ? 0 : y0;
          t.curl = { dir, cy, top: fr.top, W, H, ready: this.curlBegin(dir, { x: W, y: cy }) };
        }
        const c = t.curl;
        const py = c.cy + (p.clientY - t.y);
        const px = c.dir === 'next' ? c.W + dx * 1.25 : -c.W + dx * 2;
        const P = this.curl.clamp(px, py);
        this.curl.draw(P.x, P.y);
        return;
      }
      if (style !== 'scorri') return;
      const atStart = this.page === 0 && dx > 0, atEnd = this.page === this.pages - 1 && dx < 0;
      this.setX(this.page * this.stride - ((atStart || atEnd) ? dx / 3 : dx), false);
    };
    const end = async e => {
      if (!e?.touches?.length) unlisten();
      if (!t || !t.drag) { t = null; return; }
      const v = t.dx / Math.max(1, Date.now() - t.time);
      this.suppressClick = Date.now();
      const c = t.curl; const dx = t.dx; t = null;
      if (c) {
        await c.ready;
        const commit = c.dir === 'next' ? (dx < -40 || v < -0.35) && !(v > 0.2) : (dx > 40 || v > 0.35) && !(v < -0.2);
        const to = commit === (c.dir === 'next') ? this.curl.endPoint() : this.curl.C;
        await this.curl.run(to, 300, t => 1 - Math.pow(1 - t, 3));
        return this.curlEnd(c.dir, commit);
      }
      if (this.turnStyle === 'piega' && this.curl) { if (dx < -40 || v < -0.35) this.next(); else if (dx > 40 || v > 0.35) this.prev(); return; }
      if (dx < -40 || v < -0.35) this.next();
      else if (dx > 40 || v > 0.35) this.prev();
      else this.goPage(this.page, true);
    };

    d.addEventListener('click', e => {
      if (this.suppressClick && Date.now() - this.suppressClick < 450) return;
      const sel = d.getSelection();
      if (sel && !sel.isCollapsed) return;
      const a = e.target.closest?.('a[href]');
      if (a) { e.preventDefault(); this.onLink?.(a.getAttribute('href')); return; }
      const m = e.target.closest?.('mark.hl');
      if (m) { this.onMarkTap?.(m.dataset.id, this.toParentRect(m.getBoundingClientRect())); return; }
      const fr = this.frame.getBoundingClientRect();
      const fx = (e.clientX + fr.left) / window.innerWidth;
      this.onTap?.(fx < 0.3 ? 'prev' : fx > 0.7 ? 'next' : 'menu');
    });

    // tocchi sui margini, fuori dalla pagina
    this.stage.addEventListener('click', e => {
      if (this.suppressClick && Date.now() - this.suppressClick < 450) return;
      const fx = e.clientX / window.innerWidth;
      this.onTap?.(fx < 0.3 ? 'prev' : fx > 0.7 ? 'next' : 'menu');
    });

    let selT = null;
    d.addEventListener('selectionchange', () => {
      clearTimeout(selT);
      selT = setTimeout(() => {
        const sel = d.getSelection();
        if (!sel || sel.isCollapsed || !sel.rangeCount) { this.onSelect?.(null); return; }
        const r = sel.getRangeAt(0);
        if (!d.body.contains(r.commonAncestorContainer)) return;
        const a = this.offsetOf(r.startContainer, r.startOffset), b = this.offsetOf(r.endContainer, r.endOffset);
        const text = r.toString();
        if (!text.trim()) return;
        this.onSelect?.({ a, b, text, rect: this.toParentRect(r.getBoundingClientRect()) });
      }, 350);
    });

    let wheelT = 0;
    d.addEventListener('wheel', e => {
      e.preventDefault();
      const now = Date.now();
      if (now - wheelT < 300 || Math.abs(e.deltaY) + Math.abs(e.deltaX) < 4) return;
      wheelT = now;
      (e.deltaY + e.deltaX > 0) ? this.next() : this.prev();
    }, { passive: false });
    d.addEventListener('keydown', e => this.onKey?.(e));
  }
  clearSelection() { this.doc?.getSelection()?.removeAllRanges(); }
  toParentRect(r) {
    const f = this.frame.getBoundingClientRect();
    return { left: r.left + f.left, top: r.top + f.top, right: r.right + f.left, bottom: r.bottom + f.top, width: r.width, height: r.height };
  }
}
