// Manoscritti Word (.docx): lettura del testo, conversione in EPUB
// e copia del manoscritto con le note di lettura come commenti di Word.
import { unzip, zip } from './zip.js';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL_COMMENTS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments';
const CT_COMMENTS = 'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml';
// gli stessi caratteri invisibili che toglie il convertitore del PC
const INVIS = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;
const isInvis = ch => /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/.test(ch);
export const ORIGINALE = 'META-INF/lettore-originale.docx';

const xml = t => new DOMParser().parseFromString(t, 'application/xml');
const kids = (el, name) => [...el.childNodes].filter(n => n.nodeType === 1 && n.namespaceURI === W && (!name || n.localName === name));
const kid = (el, name) => kids(el, name)[0] || null;
const wattr = (el, name) => el?.getAttributeNS(W, name) || el?.getAttribute('w:' + name) || '';
const esc = s => String(s).replace(INVIS, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escA = s => esc(s).replace(/"/g, '&quot;');
const CONTAINERS = ['hyperlink', 'smartTag', 'ins', 'fldSimple', 'sdtContent', 'customXml'];

// Contenuto testuale di un figlio di w:r, con le stesse regole del convertitore:
// testo come appare nel libro, e html per l'EPUB.
function runChild(x) {
  switch (x.localName) {
    case 't': return { raw: x.textContent, text: x.textContent.replace(INVIS, ''), html: esc(x.textContent) };
    case 'tab': return { text: ' ', html: ' ' };
    case 'br': return wattr(x, 'type') === 'page' ? null : { text: '', html: '<br/>' };
    case 'noBreakHyphen': return { text: '-', html: '-' };
    case 'sym': {
      const code = wattr(x, 'char');
      if (!code) return null;
      const ch = String.fromCharCode(parseInt(code.slice(-4), 16));
      return { text: ch, html: esc(ch) };
    }
  }
  return null;
}
// i run di un paragrafo, anche dentro collegamenti, revisioni accettate e campi
function runsOf(node, out = []) {
  for (const c of kids(node)) {
    if (c.localName === 'r') out.push(c);
    else if (CONTAINERS.includes(c.localName)) runsOf(c, out);
    else if (c.localName === 'sdt') { const sc = kid(c, 'sdtContent'); if (sc) runsOf(sc, out); }
  }
  return out;
}
function flag(rpr, name) {
  const n = rpr && kid(rpr, name);
  if (!n) return false;
  const v = wattr(n, 'val');
  return !(v === '0' || v === 'false' || v === 'none');
}

// Paragrafi del corpo del documento (come il convertitore: solo quelli diretti di w:body)
export async function readDocx(buffer) {
  const z = await unzip(buffer);
  if (!z.has('word/document.xml')) throw new Error('Il file non sembra un documento Word.');
  const doc = xml(await z.text('word/document.xml'));
  const body = doc.getElementsByTagNameNS(W, 'body')[0];
  const paras = kids(body, 'p').map(p => {
    const ppr = kid(p, 'pPr');
    const style = wattr(ppr && kid(ppr, 'pStyle'), 'val');
    const ind = ppr && kid(ppr, 'ind'), sp = ppr && kid(ppr, 'spacing');
    const first = ind && wattr(ind, 'firstLine') ? parseInt(wattr(ind, 'firstLine')) : null;
    const left = parseInt(wattr(ind, 'left') || wattr(ind, 'start') || '0');
    const firstSz = runsOf(p).map(r => kid(r, 'rPr')).find(Boolean);
    let html = '', text = '';
    for (const r of runsOf(p)) {
      const rpr = kid(r, 'rPr');
      let s = '';
      for (const x of kids(r)) { const c = runChild(x); if (c) { s += c.html; text += c.text; } }
      if (!s) continue;
      if (wattr(rpr && kid(rpr, 'vertAlign'), 'val') === 'superscript') s = `<sup>${s}</sup>`;
      if (flag(rpr, 'smallCaps')) s = `<span class="sc">${s}</span>`;
      if (flag(rpr, 'u')) s = `<u>${s}</u>`;
      if (flag(rpr, 'i')) s = `<em>${s}</em>`;
      if (flag(rpr, 'b')) s = `<strong>${s}</strong>`;
      html += s;
    }
    for (const t of ['em', 'strong', 'u', 'sup']) html = html.split(`</${t}><${t}>`).join('');
    const m = /^(Titolo|Heading)(\d)$/i.exec(style);
    return {
      el: p, html, text, clean: text.replace(/\s+/g, ' ').trim(), level: m ? +m[2] : 0,
      jc: wattr(ppr && kid(ppr, 'jc'), 'val'), first, left,
      before: parseInt(wattr(sp, 'before') || '0'), after: parseInt(wattr(sp, 'after') || '0'),
      size: parseInt(wattr(firstSz && kid(firstSz, 'sz'), 'val') || '0')
    };
  });
  let core = null;
  if (z.has('docProps/core.xml')) core = xml(await z.text('docProps/core.xml'));
  return { zip: z, doc, body, paras, core };
}

// ---------- conversione in EPUB ----------
const CSS = `body { margin: 0; padding: 0; font-family: serif; line-height: 1.5; }
p { margin: 0; text-indent: 1.3em; text-align: justify; hyphens: auto; -webkit-hyphens: auto; }
p.ni { text-indent: 0; }
p.c { text-indent: 0; text-align: center; }
p.r { text-indent: 0; text-align: right; }
p.vuoto { text-indent: 0; height: 1.5em; }
p.sopra { margin-top: 1.5em; }
p.dopo { margin-bottom: 0.8em; }
p.rientro { margin-left: 1.5em; margin-right: 1.5em; }
h1, h2, h3 { font-weight: bold; text-align: center; text-indent: 0; hyphens: none; -webkit-hyphens: none; page-break-after: avoid; break-after: avoid; }
h1 { font-size: 1.5em; margin: 2.5em 0 1em 0; }
h2 { font-size: 1.25em; margin: 2em 0 0.6em 0; }
h1 + h2 { margin-top: 0.4em; }
h3 { font-size: 1em; font-style: italic; font-weight: normal; margin: 0 0 1.8em 0; }
.frontespizio { text-align: center; }
.frontespizio p { text-indent: 0; text-align: center; }
.frontespizio .autore { margin-top: 20%; font-size: 1.2em; font-variant: small-caps; letter-spacing: 0.05em; }
.frontespizio .titolo { margin-top: 1.5em; font-size: 1.9em; font-weight: bold; line-height: 1.2; }
.frontespizio .sottotitolo { margin-top: 1em; font-style: italic; }
.frontespizio .nota { margin-top: 1em; font-size: 0.85em; }
.sc { font-variant: small-caps; }
nav ol { list-style: none; padding-left: 1em; }
nav > ol { padding-left: 0; }
nav li { margin: 0.3em 0; }
nav a { text-decoration: none; }
`;
const xhtml = (title, body) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="it" lang="it">
<head>
<meta charset="UTF-8"/>
<title>${title}</title>
<link rel="stylesheet" type="text/css" href="stile.css"/>
</head>
<body>
${body}
</body>
</html>`;
function readableTitle(t) {
  t = t.trim();
  if (t && t === t.toUpperCase()) { const l = t.toLowerCase(); return l[0].toUpperCase() + l.slice(1); }
  return t;
}

// Converte un .docx in EPUB con lo stesso risultato del convertitore del PC.
// Il .docx originale viaggia dentro l'EPUB, così le note possono tornarci.
export const creatorOf = core => (core?.getElementsByTagNameNS('http://purl.org/dc/elements/1.1/', 'creator')[0]?.textContent || '').trim();

export async function docxToEpub(buffer, fileName, author = '') {
  const { paras, core } = await readDocx(buffer);
  author = author || creatorOf(core); // l'autore scritto nelle proprietà del documento Word
  let firstHead = paras.findIndex(p => p.level > 0);
  if (firstHead < 0) firstHead = paras.length;
  const front = paras.slice(0, firstHead).filter(p => p.clean);
  let docTitle = [...front].sort((a, b) => b.size - a.size)[0]?.clean || fileName.replace(/\.docx$/i, '');
  const title = readableTitle(docTitle);

  const n1 = paras.filter(p => p.level === 1).length, n2 = paras.filter(p => p.level === 2).length;
  const paired = n1 > 0 && n1 === n2;
  const sections = [], toc = [];
  let cur = null, hasContent = false, idx = 0;
  // un libro senza titoli diventa un'unica sezione
  if (firstHead === paras.length) { cur = { out: [], name: 'cap001.xhtml', title }; sections.push(cur); firstHead = 0; }
  for (let k = firstHead; k < paras.length; k++) {
    const p = paras[k];
    if (p.level >= 1 && p.level <= 2 && (!cur || hasContent)) {
      cur = { out: [], name: `cap${String(sections.length + 1).padStart(3, '0')}.xhtml`, title: p.clean };
      sections.push(cur); hasContent = false;
    }
    if (!cur) continue;
    if (p.level >= 1) {
      const tag = 'h' + Math.min(p.level, 3);
      const id = 't' + (++idx);
      if (p.clean) {
        cur.out.push(`<${tag} id="${id}">${p.html.replace(/<\/?strong>/g, '')}</${tag}>`);
        if (p.level <= 2) {
          let level = p.level, label = p.clean;
          if (paired) {
            level = 1;
            const prev = toc[toc.length - 1];
            if (p.level === 2 && prev && prev.file === cur.name) { prev.label += ' · ' + label; continue; }
          } else if (p.level === 2 && /^(Capitolo|Cap\.)\s*\d+$/.test(label) && paras[k + 1]?.level === 3 && paras[k + 1].clean) {
            label += ' · ' + paras[k + 1].clean;
          }
          toc.push({ level, label, file: cur.name, id });
        }
      }
      continue;
    }
    if (!p.clean) { cur.out.push('<p class="vuoto"></p>'); continue; }
    const cls = [];
    if (p.jc === 'center') cls.push('c'); else if (p.jc === 'right' || p.jc === 'end') cls.push('r');
    if (!cls.length && (p.first == null || p.first <= 0)) cls.push('ni');
    if (p.before >= 360) cls.push('sopra');
    if (p.after >= 120) cls.push('dopo');
    if (p.left >= 400) cls.push('rientro');
    cur.out.push(`<p${cls.length ? ` class="${cls.join(' ')}"` : ''}>${p.html}</p>`);
    hasContent = true;
  }

  const fb = ['<section class="frontespizio" epub:type="titlepage">', author ? `<p class="autore">${esc(author)}</p>` : '', `<p class="titolo">${esc(docTitle)}</p>`].filter(Boolean);
  for (const f of front) {
    if (f.clean === docTitle) continue;
    if (author && f.clean.toLowerCase() === author.toLowerCase()) continue;  // autore già sopra
    if (/@|battute|\+39/.test(f.clean)) continue;
    fb.push(`<p class="${f.clean === 'romanzo' ? 'sottotitolo' : 'nota'}">${esc(f.clean)}</p>`);
  }
  fb.push('</section>');

  const nav = ['<nav epub:type="toc" id="toc"><h1>Indice</h1><ol>'];
  let open = false;
  toc.forEach((v, q) => {
    const next = toc[q + 1];
    const a = `<a href="${v.file}#${v.id}">${esc(v.label)}</a>`;
    if (v.level === 1) {
      if (open) { nav.push('</ol></li>'); open = false; }
      if (next && next.level === 2) { nav.push(`<li>${a}<ol>`); open = true; } else nav.push(`<li>${a}</li>`);
    } else nav.push(`<li>${a}</li>`);
  });
  if (open) nav.push('</ol></li>');
  nav.push('</ol></nav>');

  const uid = 'urn:uuid:' + crypto.randomUUID();
  const ncx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1" xml:lang="it">
<head><meta name="dtb:uid" content="${uid}"/><meta name="dtb:depth" content="2"/><meta name="dtb:totalPageCount" content="0"/><meta name="dtb:maxPageNumber" content="0"/></head>
<docTitle><text>${esc(title)}</text></docTitle><navMap>
${toc.map((v, o) => `<navPoint id="np${o + 1}" playOrder="${o + 1}"><navLabel><text>${esc(v.label)}</text></navLabel><content src="${v.file}#${v.id}"/></navPoint>`).join('\n')}
</navMap></ncx>`;
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="it">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="uid">${uid}</dc:identifier>
<dc:title>${esc(title)}</dc:title>
${author ? `<dc:creator id="autore">${esc(author)}</dc:creator>` : ''}
<dc:language>it</dc:language>
${author ? `<dc:rights>© ${esc(author)}</dc:rights>` : ''}
<meta property="dcterms:modified">${now}</meta>
</metadata>
<manifest>
<item id="css" href="stile.css" media-type="text/css"/>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
<item id="fronte" href="frontespizio.xhtml" media-type="application/xhtml+xml"/>
${sections.map(s => `<item id="${s.name.replace('.xhtml', '')}" href="${s.name}" media-type="application/xhtml+xml"/>`).join('\n')}
</manifest>
<spine toc="ncx">
<itemref idref="fronte"/>
${sections.map(s => `<itemref idref="${s.name.replace('.xhtml', '')}"/>`).join('\n')}
<itemref idref="nav" linear="no"/>
</spine>
</package>`;
  const container = '<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';
  const bytes = await zip([
    { name: 'mimetype', data: 'application/epub+zip', store: true },
    { name: 'META-INF/container.xml', data: container },
    { name: 'OEBPS/content.opf', data: opf },
    { name: 'OEBPS/stile.css', data: CSS },
    { name: 'OEBPS/toc.ncx', data: ncx },
    { name: 'OEBPS/nav.xhtml', data: xhtml('Indice', nav.join('\n')) },
    { name: 'OEBPS/frontespizio.xhtml', data: xhtml(esc(title), fb.join('\n')) },
    ...sections.map(s => ({ name: 'OEBPS/' + s.name, data: xhtml(esc(s.title), s.out.join('\n')) })),
    { name: ORIGINALE, data: new Uint8Array(buffer), store: true }
  ]);
  return { bytes, title };
}

// ---------- commenti di Word ----------
// Divide un run in più run, uno per ogni elemento di contenuto, con la stessa formattazione.
function explode(run) {
  const rpr = kid(run, 'rPr');
  const items = kids(run).filter(x => x.localName !== 'rPr');
  if (items.length <= 1) return [run];
  const out = items.map(x => {
    const r = run.ownerDocument.createElementNS(W, 'w:r');
    if (rpr) r.append(rpr.cloneNode(true));
    r.append(x);
    return r;
  });
  run.replaceWith(...out);
  return out;
}
// Divide un run di solo testo prima del carattere k (contato senza invisibili).
function splitText(run, k) {
  const t = kid(run, 't');
  const raw = t.textContent;
  let seen = 0, i = 0;
  for (; i < raw.length && seen < k; i++) if (!isInvis(raw[i])) seen++;
  if (i <= 0 || i >= raw.length) return null;
  const second = run.cloneNode(true);
  t.textContent = raw.slice(0, i); t.setAttribute('xml:space', 'preserve');
  const t2 = kid(second, 't'); t2.textContent = raw.slice(i); t2.setAttribute('xml:space', 'preserve');
  run.after(second);
  return second;
}
const runLen = r => kids(r).reduce((n, x) => n + (x.localName === 'rPr' ? 0 : (runChild(x)?.text.length || 0)), 0);

// Punto nel paragrafo (prima del carattere `off`): restituisce il run che comincia lì.
// end=true: restituisce il run che finisce lì.
function pointAt(p, off, end) {
  let runs = runsOf(p.el).flatMap(explode), pos = 0;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i], len = runLen(r);
    if (!len) continue;
    if (!end && off >= pos && off < pos + len) {
      if (off === pos) return r;
      return splitText(r, off - pos) || r;
    }
    if (end && off > pos && off <= pos + len) {
      if (off === pos + len) return r;
      splitText(r, off - pos);
      return r;
    }
    pos += len;
  }
  return null;
}

// Aggiunge i commenti al documento. Ogni voce: { p1, o1, p2, o2, text, date }.
// p = indice del paragrafo in readDocx().paras, o = carattere nel testo del paragrafo.
export async function docxWithComments(buffer, items, author = '') {
  const d = await readDocx(buffer);
  author = author || creatorOf(d.core) || 'Lettore';
  const { zip: z, doc } = d;
  let cdoc, cPath = 'word/comments.xml';
  const relsPath = 'word/_rels/document.xml.rels';
  const rels = xml(await z.text(relsPath));
  const relEls = [...rels.getElementsByTagName('Relationship')];
  const rel = relEls.find(r => r.getAttribute('Type') === REL_COMMENTS);
  if (rel) cPath = 'word/' + rel.getAttribute('Target').replace(/^\/?word\//, '').replace(/^\//, '');
  if (rel && z.has(cPath)) cdoc = xml(await z.text(cPath));
  else cdoc = xml(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments xmlns:w="${W}"/>`);
  let nextId = 0;
  for (const e of doc.getElementsByTagNameNS(W, 'commentRangeStart')) nextId = Math.max(nextId, +wattr(e, 'id') + 1);
  for (const e of cdoc.getElementsByTagNameNS(W, 'comment')) nextId = Math.max(nextId, +wattr(e, 'id') + 1);
  const initials = author.split(/\s+/).map(w => w[0] || '').join('').toUpperCase();
  const mk = (name, attrs = {}) => { const e = doc.createElementNS(W, 'w:' + name); for (const [k, v] of Object.entries(attrs)) e.setAttributeNS(W, 'w:' + k, v); return e; };

  let placed = 0;
  // dalla fine all'inizio: le divisioni dei run non spostano i punti ancora da fare
  const sorted = [...items].sort((a, b) => b.p1 - a.p1 || b.o1 - a.o1);
  for (const it of sorted) {
    const pa = d.paras[it.p1], pb = d.paras[it.p2];
    if (!pa || !pb) continue;
    // prima l'inizio, poi la fine: la divisione per la fine lascia intatto il run d'inizio
    const startRun = pointAt(pa, it.o1, false);
    const endRun = startRun && pointAt(pb, it.o2, true);
    if (!startRun || !endRun) continue;
    const id = String(nextId++);
    startRun.before(mk('commentRangeStart', { id }));
    const ref = mk('r'); ref.append(mk('commentReference', { id }));
    endRun.after(mk('commentRangeEnd', { id }), ref);
    const c = cdoc.createElementNS(W, 'w:comment');
    c.setAttributeNS(W, 'w:id', id); c.setAttributeNS(W, 'w:author', author);
    c.setAttributeNS(W, 'w:initials', initials); c.setAttributeNS(W, 'w:date', new Date(it.date || Date.now()).toISOString().replace(/\.\d+Z$/, 'Z'));
    for (const line of String(it.text || '').split(/\n/)) {
      const p = cdoc.createElementNS(W, 'w:p'), r = cdoc.createElementNS(W, 'w:r'), t = cdoc.createElementNS(W, 'w:t');
      t.setAttribute('xml:space', 'preserve'); t.textContent = line;
      r.append(t); p.append(r); c.append(p);
    }
    cdoc.documentElement.append(c);
    placed++;
  }

  const ser = x => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n' + new XMLSerializer().serializeToString(x.documentElement);
  const changed = new Map([['word/document.xml', ser(doc)], [cPath, ser(cdoc)]]);
  if (!rel) {
    const ids = relEls.map(r => r.getAttribute('Id'));
    let n = 1; while (ids.includes('rId' + n)) n++;
    const r = rels.createElementNS(rels.documentElement.namespaceURI, 'Relationship');
    r.setAttribute('Id', 'rId' + n); r.setAttribute('Type', REL_COMMENTS); r.setAttribute('Target', 'comments.xml');
    rels.documentElement.append(r);
    changed.set(relsPath, ser(rels));
  }
  const ct = xml(await z.text('[Content_Types].xml'));
  if (![...ct.getElementsByTagName('Override')].some(o => o.getAttribute('PartName') === '/' + cPath)) {
    const o = ct.createElementNS(ct.documentElement.namespaceURI, 'Override');
    o.setAttribute('PartName', '/' + cPath); o.setAttribute('ContentType', CT_COMMENTS);
    ct.documentElement.append(o);
    changed.set('[Content_Types].xml', ser(ct));
  }
  const names = [...z.names];
  for (const n of changed.keys()) if (!names.includes(n)) names.push(n);
  const entries = [];
  for (const n of names) entries.push({ name: n, data: changed.has(n) ? changed.get(n) : await z.bytes(n) });
  return { bytes: await zip(entries), placed };
}
