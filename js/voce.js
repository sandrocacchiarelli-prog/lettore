// Lettura ad alta voce con le voci del sistema (Google sul telefono, Microsoft o Google sul PC).
// Si legge una frase alla volta: la frase è evidenziata e le pagine girano da sole.

const synth = window.speechSynthesis;
const BLOCK = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,dd,dt,figcaption,td,th,pre,div';
const SENT = /[^.!?…]*[.!?…]+["»”’)\]]*\s*|[^.!?…]+$/g;

export const voceDisponibile = () => !!synth && typeof SpeechSynthesisUtterance === 'function';

export function vociItaliane() {
  if (!voceDisponibile()) return [];
  const all = synth.getVoices();
  const it = all.filter(v => /^it([-_]|$)/i.test(v.lang));
  const score = v => (/natural|neural/i.test(v.name) ? 0 : /online/i.test(v.name) ? 1 : /google/i.test(v.name) ? 2 : 3);
  return (it.length ? it : all).slice().sort((a, b) => score(a) - score(b) || a.name.localeCompare(b.name));
}
export function quandoVoci() {
  return new Promise(res => {
    if (!voceDisponibile()) return res([]);
    if (synth.getVoices().length) return res(vociItaliane());
    const t = setTimeout(() => res(vociItaliane()), 2500);
    synth.addEventListener('voiceschanged', () => { clearTimeout(t); res(vociItaliane()); }, { once: true });
  });
}

export class Narratore {
  constructor(reader, settings, onState) {
    this.r = reader; this.settings = settings; this.onState = onState;
    this.state = 'fermo'; // fermo | legge | pausa
    this.list = []; this.i = 0; this.gen = 0; this.auto = false; this.fallite = 0;
  }

  // frasi del capitolo aperto, con la loro posizione nel testo
  frasi() {
    const out = [];
    let cur = null;
    const flush = () => {
      if (!cur) return;
      SENT.lastIndex = 0;
      let m;
      while ((m = SENT.exec(cur.text)) && m[0]) {
        // frasi molto lunghe: si spezzano alle virgole (alcune voci si interrompono dopo 15 secondi)
        const parts = [];
        let rest = m[0];
        while (rest.length > 260) {
          let cut = -1, mm; const re = /[,;:]\s*/g;
          while ((mm = re.exec(rest)) && mm.index < 220) cut = mm.index + mm[0].length;
          if (cut <= 0) cut = rest.lastIndexOf(' ', 220);
          if (cut <= 0) cut = 220;
          parts.push(rest.slice(0, cut)); rest = rest.slice(cut);
        }
        parts.push(rest);
        let k = cur.a + m.index;
        for (const s of parts) {
          if (/[\p{L}\p{N}]/u.test(s)) out.push({ a: k, b: k + s.length, text: s.replace(/\s+/g, ' ').trim() });
          k += s.length;
        }
      }
      cur = null;
    };
    for (const { node, start } of this.r.nodes) {
      const blk = node.parentElement?.closest(BLOCK) || node.parentElement;
      if (!cur || cur.blk !== blk) { flush(); cur = { blk, a: start, text: '' }; }
      cur.text += node.data;
    }
    flush();
    return out;
  }

  prepara(from) {
    this.list = this.frasi(); this.spineLetto = this.r.spine;
    let i = this.list.findIndex(f => f.b > from);
    if (i < 0) i = this.list.length;
    this.i = i;
    // se si parte a metà frase, si legge dal punto della pagina
    if (this.list[i] && this.list[i].a < from) this.list[i] = { ...this.list[i], a: from, text: this.r.textOf(from, this.list[i].b).replace(/\s+/g, ' ').trim() };
  }
  async start(from) {
    if (!voceDisponibile()) return false;
    this.prepara(from);
    this.set('legge');
    this.parla();
    return true;
  }
  set(s) { this.state = s; this.onState?.(s); }

  voce() {
    const all = synth.getVoices();
    return all.find(v => v.voiceURI === this.settings.ttsVoice) || vociItaliane()[0] || null;
  }

  async parla() {
    const gen = ++this.gen;
    synth.cancel();
    if (this.state !== 'legge') return;
    if (this.i >= this.list.length) {
      // fine del capitolo: si passa al successivo
      const r = this.r;
      if (r.spine < r.book.spine.length - 1) {
        this.auto = true;
        await r.goTo(r.spine + 1, { page: 0 });
        await new Promise(res => setTimeout(res, 30));
        this.auto = false;
        if (gen !== this.gen || this.state !== 'legge') return;
        this.prepara(0);
        return this.parla();
      }
      this.stop(); this.onState?.('fine');
      return;
    }
    const f = this.list[this.i];
    await this.segui(f.a);
    if (gen !== this.gen || this.state !== 'legge') return;
    this.evidenzia(f.a, f.b);
    const u = new SpeechSynthesisUtterance(f.text);
    u.lang = 'it-IT';
    const v = this.voce(); if (v) { u.voice = v; u.lang = v.lang; }
    u.rate = this.settings.ttsRate || 1;
    // se la frase continua nella pagina dopo, si gira quando la voce ci arriva
    const pageEnd = this.r.page < this.r.pages - 1 ? this.r.firstOffset(this.r.page + 1) : Infinity;
    let girata = false;
    u.onboundary = e => {
      if (girata || gen !== this.gen || e.name !== 'word') return;
      if (f.a + e.charIndex >= pageEnd) { girata = true; this.segui(pageEnd); }
    };
    let partita = false;
    const t0 = Date.now();
    u.onstart = () => { partita = true; };
    u.onend = () => {
      if (gen !== this.gen || this.state !== 'legge') return;
      // la voce non è partita: si riprova una volta, poi ci si ferma invece di correre avanti
      if (!partita && Date.now() - t0 < 300) {
        if (++this.fallite >= 2) { this.fallite = 0; this.stop(); this.onState?.('errore'); return; }
        return this.parla();
      }
      this.fallite = 0;
      this.i++;
      this.parla();
    };
    u.onerror = e => {
      if (gen !== this.gen || e.error === 'interrupted' || e.error === 'canceled') return;
      this.stop(); this.onState?.('errore');
    };
    this.u = u; // Chrome perde l'evento di fine se l'oggetto viene liberato
    synth.speak(u);
  }

  // gira la pagina fino al punto letto
  async segui(off) {
    const r = this.r;
    const p = r.pageForOffset(off);
    if (p === r.page || r.turning) return;
    this.auto = true;
    if (p === r.page + 1) await r.next(); else r.goPage(p, false);
    await new Promise(res => setTimeout(res, 30));
    this.auto = false;
  }

  evidenzia(a, b) {
    const w = this.r.win;
    if (!w?.CSS?.highlights || !w.Highlight) return;
    const rg = this.r.rangeOf(a, b);
    if (rg) w.CSS.highlights.set('voce', new w.Highlight(rg)); else w.CSS.highlights.delete('voce');
  }
  spegniEvidenza() { this.r.win?.CSS?.highlights?.delete('voce'); }

  pausa() { if (this.state !== 'legge') return; this.gen++; synth.cancel(); this.set('pausa'); }
  riprendi() { if (this.state !== 'pausa') return; this.set('legge'); this.parla(); }
  salta(n) {
    if (this.state === 'fermo' || !this.list.length) return;
    this.i =Math.max(0, Math.min(this.list.length - 1, this.i + n));
    if (this.state === 'legge') this.parla(); else this.evidenzia(this.list[this.i].a, this.list[this.i].b);
  }
  velocita(rate) { this.settings.ttsRate = rate; if (this.state === 'legge') this.parla(); }
  // l'utente ha sfogliato a mano: si riparte dalla nuova pagina
  riparti(info) {
    if (this.state === 'fermo' || this.auto) return;
    const f = this.list[this.i];
    if (f && info.s === this.spineLetto && f.a >= info.first && f.a < info.end) return; // stessa pagina (es. carattere cambiato)
    if (this.state === 'pausa') { this.prepara(info.first); this.spegniEvidenza(); return; }
    this.start(info.first);
  }
  stop() { this.gen++; synth?.cancel(); this.spegniEvidenza(); this.list = []; this.set('fermo'); }
}
