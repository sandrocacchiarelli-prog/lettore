import { db, alive } from './db.js';
import { openEpub, bookId } from './epub.js';
import { Reader } from './reader.js';
import { Curl } from './curl.js';
import { Narratore, voceDisponibile, quandoVoci, vociItaliane } from './voce.js';
import { sync, AuthNeeded } from './sync.js';
import { unzip } from './zip.js';
import { docxToEpub, readDocx, docxWithComments, ORIGINALE } from './docx.js';
import { haystack, anchorOf, locate, blocksOf, diffBlocks } from './anchor.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- impostazioni ----------
const DEFAULTS = { fontSize: 20, font: 'serif', lineHeight: 1.55, margin: 'm', justify: true, theme: 'seppia', columns: 'auto', turn: 'piega', wake: true, ttsRate: 1, ttsVoice: '', showChanges: true, nome: '' };
const settings = Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem('lettore.settings') || '{}'));
if (settings.anim === false) settings.turn = 'no';
delete settings.anim;
const saveSettings = () => localStorage.setItem('lettore.settings', JSON.stringify(settings));
function applyTheme() {
  document.documentElement.dataset.theme = settings.theme;
  const bar = { bianco: '#ffffff', seppia: '#f4ecd8', notte: '#1f2023', nero: '#000000' }[settings.theme];
  document.querySelector('meta[name=theme-color]').content = bar;
}
applyTheme();

// ---------- avvisi ----------
let toastT;
function toast(text, action, fn, ms = 3500) {
  $('#toastText').textContent = text;
  const b = $('#toastAct');
  b.hidden = !action; b.textContent = action || '';
  b.onclick = () => { $('#toast').hidden = true; fn?.(); };
  $('#toast').hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { $('#toast').hidden = true; }, action ? Math.max(ms, 7000) : ms);
}
function confirmBox(text, yes = 'Conferma', no = 'Annulla') {
  return new Promise(res => {
    $('#confirmText').textContent = text; $('#confirmYes').textContent = yes; $('#confirmNo').textContent = no;
    $('#confirmDlg').hidden = false;
    $('#confirmYes').onclick = () => { $('#confirmDlg').hidden = true; res(true); };
    $('#confirmNo').onclick = () => { $('#confirmDlg').hidden = true; res(false); };
  });
}
const ago = t => {
  if (!t) return '';
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'adesso'; if (m < 60) return `${m} min fa`;
  const h = Math.round(m / 60); if (h < 24) return `${h} ${h === 1 ? 'ora' : 'ore'} fa`;
  const d = Math.round(h / 24); if (d === 1) return 'ieri'; if (d < 30) return `${d} giorni fa`;
  return new Date(t).toLocaleDateString('it-IT');
};
const hue = id => parseInt(id.slice(0, 6), 16) % 360;

// ---------- biblioteca ----------
async function renderLibrary() {
  const metas = (await db.all('meta')).filter(alive).sort((a, b) => (b.lastOpen || 0) - (a.lastOpen || 0) || (b.added || 0) - (a.added || 0));
  const files = new Set(await db.keys('files'));
  $('#empty').hidden = metas.length > 0;
  $('#grid').innerHTML = metas.map(m => {
    const pct = Math.round((m.pos?.pct || 0) * 100);
    const missing = !files.has(m.id);
    const info = missing ? 'da scaricare da Drive' : (m.lastOpen ? `${pct}% · ${ago(m.lastOpen)}` : 'da iniziare');
    return `<div class="book${missing ? ' missing' : ''}">
      <button class="open" data-id="${m.id}" style="all:unset;cursor:pointer;display:flex;flex-direction:column;gap:8px">
        <div class="cover" style="--h:${hue(m.id)}"><span></span><span class="c-title">${esc(m.title)}</span><span class="c-author">${esc(m.author)}</span></div>
        <div class="t">${esc(m.title)}</div>
        <div class="meter"><i style="width:${pct}%"></i></div>
        <div class="p">${info}</div>
      </button>
      <button class="more" data-id="${m.id}" aria-label="Opzioni">⋮</button></div>`;
  }).join('');
  for (const b of document.querySelectorAll('#grid .open')) b.onclick = () => openBook(b.dataset.id);
  for (const b of document.querySelectorAll('#grid .more')) b.onclick = e => { e.stopPropagation(); bookMenu(b.dataset.id); };
}

async function bookMenu(id) {
  const m = await db.get('meta', id);
  openSheet(m.title, body => {
    body.innerHTML = `<p class="muted">${esc(m.author)}</p>
      <p class="muted">Aggiunto ${ago(m.added)} · ${(m.notes || []).filter(n => !n.del).length} note · ${(m.bookmarks || []).filter(n => !n.del).length} segnalibri</p>
      <div class="row-actions"><button class="btn danger" id="delBook">Rimuovi dalla biblioteca</button></div>
      <p class="muted">Se la sincronizzazione è attiva, il libro sparisce anche dagli altri dispositivi.</p>`;
    $('#delBook').onclick = async () => {
      if (!await confirmBox(`Rimuovere «${m.title}» dalla biblioteca, insieme alle sue note? Il tuo file originale sul telefono o sul PC non viene toccato.`, 'Rimuovi')) return;
      m.deleted = Date.now();
      await db.put('meta', m); await db.del('files', id);
      closeSheet(); renderLibrary(); autoSync();
    };
  });
}

const sameTitle = (a, b) => String(a || '').toLowerCase().replace(/\s+/g, ' ').trim() === String(b || '').toLowerCase().replace(/\s+/g, ' ').trim();

async function importFiles(fileList) {
  let ok = 0, versions = 0;
  for (const f of fileList) {
    try {
      let buf = await f.arrayBuffer();
      let id;
      if (/\.docx$/i.test(f.name)) {
        toast(`Converto «${f.name}»…`);
        id = await bookId(buf); // lo stesso manoscritto dà sempre lo stesso libro
        buf = (await docxToEpub(buf, f.name)).bytes.buffer;
      } else id = await bookId(buf);
      const book = await openEpub(buf);
      const old = await db.get('meta', id);
      if (alive(old) && await db.get('files', id)) { toast(`«${book.title}» è già nella biblioteca, uguale.`); book.close(); continue; }
      const prev = (await db.all('meta')).filter(m => alive(m) && m.id !== id && sameTitle(m.title, book.title)).sort((a, b) => (b.added || 0) - (a.added || 0))[0];
      if (prev && await db.get('files', prev.id) && await confirmBox(`«${prev.title}» è già nella biblioteca. Questa è una nuova versione dello stesso libro? Le note, i segnalibri e il punto di lettura passano sulla nuova, e i passi cambiati restano segnati.`, 'Nuova versione', 'Libro a parte')) {
        toast('Porto le note sulla nuova versione…', null, null, 20000);
        const r = await newVersion(prev, book, id, buf);
        book.close();
        toast(r.lost ? `Nuova versione caricata. ${r.lost} ${r.lost === 1 ? 'nota non ritrovata' : 'note non ritrovate'}: sono in fondo alle note.` : `Nuova versione caricata. ${r.changed} paragrafi nuovi o ritoccati.`, null, null, 6000);
        ok++; versions++; continue;
      }
      const lengths = await book.lengths();
      book.close();
      await db.put('files', { id, data: buf });
      await db.put('meta', { ...(old || {}), id, title: book.title, author: book.author, size: buf.byteLength, added: Date.now(), deleted: old?.deleted || 0, lastOpen: old?.lastOpen || 0, pos: old?.pos || null, notes: old?.notes || [], bookmarks: old?.bookmarks || [], lengths });
      ok++;
    } catch (e) { console.error(e); toast(`${f.name}: ${e.message}`); }
  }
  if (ok) { if (!versions) toast(ok === 1 ? 'Libro aggiunto.' : `${ok} libri aggiunti.`); navigator.storage?.persist?.(); }
  renderLibrary(); if (ok) autoSync();
}

// ---------- versioni ----------
async function chaptersOf(book) {
  const units = [], blocks = [];
  for (let s = 0; s < book.spine.length; s++) {
    const body = (await book.chapter(s)).body;
    units.push(body.textContent); blocks.push(blocksOf(body));
  }
  return { units, blocks };
}
// La nuova versione prende il posto della vecchia: note, segnalibri e posizione
// vengono cercati nel testo nuovo; i paragrafi nuovi o ritoccati restano segnati.
async function newVersion(prev, book, id, buf) {
  const oldBook = await openEpub((await db.get('files', prev.id)).data);
  const A = await chaptersOf(oldBook), B = await chaptersOf(book);
  oldBook.close();
  const H = haystack(B.units), now = Date.now();
  const move = (s, a, b) => {
    if (s == null || s < 0 || !A.units[s]) return null;
    const loc = locate(H, anchorOf(A.units, s, a, b));
    if (!loc) return null;
    return { s: loc.u1, a: loc.o1, b: loc.u2 === loc.u1 ? loc.o2 : B.units[loc.u1].length };
  };
  let lost = 0;
  const notes = (prev.notes || []).filter(n => !n.del).map(n => {
    if (n.lost) return { ...n, up: now };
    const m = move(n.s, n.a, n.b);
    if (!m) { lost++; return { ...n, lost: true, s: -1, up: now }; }
    return { ...n, ...m, up: now };
  });
  const bookmarks = (prev.bookmarks || []).filter(b => !b.del).map(b => {
    const m = move(b.s, b.c, Math.min(b.c + 60, A.units[b.s]?.length || 0));
    return m ? { ...b, s: m.s, c: m.a, up: now } : null;
  }).filter(Boolean);
  let pos = null;
  if (prev.pos) {
    const m = move(prev.pos.s, prev.pos.c, Math.min(prev.pos.c + 60, A.units[prev.pos.s]?.length || 0));
    if (m) pos = { ...prev.pos, s: m.s, c: m.a, at: now, dev: sync.device() };
  }
  const d = diffBlocks(A.blocks, B.blocks);
  const changes = { at: now, from: prev.added || 0, list: d.list, removed: d.removed };
  const lengths = B.units.map(u => u.length);
  await db.put('files', { id, data: buf });
  await db.put('meta', { id, title: book.title, author: book.author, size: buf.byteLength, added: now, deleted: 0, lastOpen: prev.lastOpen || 0, pos, notes, bookmarks, lengths, changes });
  prev.deleted = now;
  await db.put('meta', prev); await db.del('files', prev.id);
  return { lost, changed: d.list.length };
}

$('#fileInput').onchange = e => { importFiles([...e.target.files]); e.target.value = ''; };
// trascinamento dei file sul PC
let dragN = 0;
addEventListener('dragenter', e => { if (e.dataTransfer?.types?.includes('Files') && !$('#library').hidden) { dragN++; $('#dropzone').hidden = false; } });
addEventListener('dragleave', () => { if (--dragN <= 0) { dragN = 0; $('#dropzone').hidden = true; } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); dragN = 0; $('#dropzone').hidden = true; const fs = [...(e.dataTransfer?.files || [])].filter(f => /\.(epub|docx)$/i.test(f.name)); if (fs.length) importFiles(fs); });
// apertura dei file .epub dal sistema (app installata sul PC)
if ('launchQueue' in window) launchQueue.setConsumer(async p => { if (p.files?.length) importFiles(await Promise.all(p.files.map(h => h.getFile()))); });

// ---------- lettura ----------
const R = { meta: null, book: null, posInfo: null, sel: null, editing: null, wake: null };
const reader = new Reader({
  wrap: $('#frameWrap'), frame: $('#frame'), stage: $('#stage'), settings,
  runHead: $('#runHead'), runFoot: $('#runFoot'), ribbon: $('#ribbon'),
  ghost: { sheet: $('#ghost'), wrap: $('#ghost .gwrap'), frame: $('#ghostFrame'), head: $('#ghost .ghead'), foot: $('#ghost .gfoot'), ribbon: $('#ghost .gribbon') },
  curl: new Curl($('#reader'), { shadow: $('#curlShadow'), frontShade: $('#curlFrontShade'), flapBox: $('#curlFlapBox'), flap: $('#curlFlap') }),
  onPage: info => { onPage(info); narr.riparti(info); },
  onTap: z => { hideSel(); if (z === 'menu') toggleUi(); else { setUi(false); z === 'next' ? reader.next() : reader.prev(); } },
  onSelect: s => showSel(s),
  onMarkTap: (id, rect) => showSelForMark(id, rect),
  onLink: href => followLink(href),
  onEdge: w => toast(w === 'end' ? 'Fine del libro.' : 'Inizio del libro.'),
  onKey: e => onKey(e)
});

// ---------- lettura ad alta voce ----------
const RATES = [0.8, 0.9, 1, 1.15, 1.3, 1.5, 1.75];
const fmtRate = r => String(r).replace('.', ',') + '×';
const PLAY = 'M8 5v14l11-7z', PAUSE = 'M7 5h4v14H7zm6 0h4v14h-4z';
const narr = new Narratore(reader, settings, st => {
  $('#ttsBar').hidden = st === 'fermo' || st === 'fine' || st === 'errore';
  $('#ttsBtn').classList.toggle('on', st === 'legge' || st === 'pausa');
  $('#ttsPlayPath').setAttribute('d', st === 'legge' ? PAUSE : PLAY);
  $('#ttsPlay').setAttribute('aria-label', st === 'legge' ? 'Pausa' : 'Continua');
  $('#ttsRate').textContent = fmtRate(settings.ttsRate || 1);
  if (st === 'fine') toast('Fine del libro.');
  if (st === 'errore') toast('La voce si è interrotta. Prova a scegliere un\'altra voce in Aa.');
});
$('#ttsBtn').onclick = async () => {
  if (narr.state !== 'fermo') { narr.stop(); return; }
  if (!voceDisponibile()) { toast('Questo browser non sa leggere ad alta voce.'); return; }
  const voci = await quandoVoci();
  if (!voci.length) { toast('Non trovo voci installate. Sul telefono: Impostazioni > Gestione generale > Sintesi vocale.'); return; }
  setUi(false);
  narr.start(R.posInfo?.first ?? 0);
};
if (voceDisponibile()) quandoVoci(); // le voci arrivano in ritardo: si chiedono subito
$('#ttsPlay').onclick =() => narr.state === 'legge' ? narr.pausa() : narr.riprendi();
$('#ttsBack').onclick = () => narr.salta(-1);
$('#ttsFwd').onclick = () => narr.salta(1);
$('#ttsClose').onclick = () => narr.stop();
$('#ttsRate').onclick = () => {
  const i = RATES.indexOf(settings.ttsRate);
  const r = RATES[(i + 1) % RATES.length];
  narr.velocita(r); saveSettings();
  $('#ttsRate').textContent = fmtRate(r);
};

async function openBook(id) {
  // se il permesso Google è scaduto, lo si rinnova ora (serve il tocco dell'utente)
  let syncP = null;
  if (sync.enabled()) syncP = (sync.hasToken() ? Promise.resolve() : sync.requestToken()).then(() => sync.run()).catch(e => { if (!(e instanceof AuthNeeded)) console.warn(e); });
  let file = await db.get('files', id);
  if (!file) {
    toast('Scarico il libro da Google Drive…');
    if (syncP) await syncP;
    file = await db.get('files', id);
    if (!file) { toast('Il libro non è ancora disponibile su questo dispositivo. Collega Google Drive e sincronizza.'); renderLibrary(); return; }
  }
  if (syncP) await Promise.race([syncP, sleep(2500)]);
  let meta = await db.get('meta', id);
  let book;
  try { book = await openEpub(file.data); } catch (e) { toast('Impossibile aprire il libro: ' + e.message); return; }
  if (!meta.lengths || meta.lengths.length !== book.spine.length) meta.lengths = await book.lengths();
  meta.lastOpen = Date.now();
  await db.put('meta', meta);
  R.meta = meta; R.book = book; R.lastLocalAt = meta.pos?.at || 0;
  try { R.hasDocx = (await unzip(file.data)).has(ORIGINALE); } catch { R.hasDocx = false; }
  $('#bookTitle').textContent = meta.title;
  $('#library').hidden = true; $('#reader').hidden = false;
  history.pushState({ reading: id }, '');
  setUi(false);
  reader.changes = settings.showChanges ? meta.changes?.list || [] : [];
  await reader.open(book, meta.pos, (meta.notes || []).filter(n => !n.lost));
  if (meta.pos?.dev && meta.pos.dev !== sync.device()) toast(`Ripreso dal punto letto su ${meta.pos.dev}.`);
  keepAwake(true);
  syncP?.then(() => checkRemotePos());
}

async function closeBook(fromPop = false) {
  if (!R.book) return;
  hideSel(); closeSheet(); keepAwake(false); narr.stop();
  await saveMeta();
  reader.close(); R.book.close(); R.book = null; R.meta = null;
  $('#reader').hidden = true; $('#library').hidden = false;
  if (!fromPop && history.state?.reading) history.back();
  renderLibrary(); autoSync(true);
}
addEventListener('popstate', () => { if (!$('#sheet').hidden) { closeSheet(); if (R.book) history.pushState({ reading: R.meta.id }, ''); return; } if (R.book) closeBook(true); });
$('#backBtn').onclick = () => closeBook();

let saveT;
function saveMeta() { clearTimeout(saveT); return R.meta ? db.put('meta', R.meta) : Promise.resolve(); }
function onPage(info) {
  if (!R.meta) return;
  R.posInfo = info;
  const L = R.meta.lengths || [];
  const total = L.reduce((a, b) => a + b, 0) || 1;
  const before = L.slice(0, info.s).reduce((a, b) => a + b, 0);
  const pct = Math.min(1, (before + info.c) / total);
  R.meta.pos = { s: info.s, c: info.c, pct, at: Date.now(), dev: sync.device() };
  R.lastLocalAt = R.meta.pos.at;
  clearTimeout(saveT); saveT = setTimeout(saveMeta, 600);
  autoSync();
  // testate
  const chap = chapterLabel(info.s);
  $('#runHead').textContent = R.meta.title;
  $('#footLeft').textContent = chap;
  $('#footRight').textContent = `pag. ${info.page + 1} di ${info.pages} · ${Math.round(pct * 100)}%`;
  $('#chapName').textContent = chap;
  $('#progPage').textContent = `Pagina ${info.page + 1} di ${info.pages} nel capitolo`;
  $('#progPct').textContent = `${Math.round(pct * 100)}% letto`;
  $('#progress').value = Math.round(pct * 1000);
  const marked = bookmarkHere();
  $('#ribbon').hidden = !marked;
  $('#markBtn').classList.toggle('on', !!marked);
}
function chapterLabel(s) {
  const toc = R.book?.toc || [];
  let best = null;
  for (const t of toc) if (t.s <= s && (!best || t.s >= best.s)) best = t;
  return best ? best.label : '';
}
function bookmarkHere() {
  const p = R.posInfo; if (!p) return null;
  return (R.meta.bookmarks || []).find(b => !b.del && b.s === p.s && b.c >= p.first && b.c < p.end);
}

// barre
const setUi = on => { $('#reader').classList.toggle('ui', on); if (!on) $('#reader').classList.remove('ui'); };
const toggleUi = () => setUi(!$('#reader').classList.contains('ui'));
$('#progress').oninput = () => {
  const L = R.meta?.lengths; if (!L) return;
  const total = L.reduce((a, b) => a + b, 0);
  let want = $('#progress').value / 1000 * total, s = 0;
  while (s < L.length - 1 && want >= L[s]) { want -= L[s]; s++; }
  $('#progPct').textContent = `${Math.round($('#progress').value / 10)}% · ${chapterLabel(s)}`;
};
$('#progress').onchange = () => {
  const L = R.meta?.lengths; if (!L) return;
  const total = L.reduce((a, b) => a + b, 0);
  let want = $('#progress').value / 1000 * total, s = 0;
  while (s < L.length - 1 && want >= L[s]) { want -= L[s]; s++; }
  reader.goTo(s, { c: Math.floor(want) });
};

function onKey(e) {
  if (!R.book || !$('#sheet').hidden || !$('#noteDlg').hidden || e.target.closest?.('input,textarea')) return;
  if (['ArrowRight', 'PageDown', ' '].includes(e.key)) { e.preventDefault(); reader.next(); }
  else if (['ArrowLeft', 'PageUp'].includes(e.key)) { e.preventDefault(); reader.prev(); }
  else if (e.key === 'Escape') toggleUi();
}
addEventListener('keydown', onKey);

async function keepAwake(on) {
  try {
    if (on && settings.wake && 'wakeLock' in navigator && document.visibilityState === 'visible') R.wake = await navigator.wakeLock.request('screen');
    else { await R.wake?.release(); R.wake = null; }
  } catch { /* non supportato */ }
}

function followLink(href) {
  if (/^(https?:|mailto:)/i.test(href)) { open(href, '_blank', 'noopener'); return; }
  const base = R.book.spine[reader.spine];
  const [p, frag] = href.split('#');
  const path = p ? R.book.resolve(base, p) : base;
  const s = R.book.spine.indexOf(path);
  if (s >= 0) reader.goTo(s, frag ? { frag: decodeURIComponent(frag) } : { page: 0 });
}

// ---------- segnalibri ----------
$('#markBtn').onclick = () => {
  const here = bookmarkHere();
  R.meta.bookmarks ||= [];
  if (here) { here.del = true; here.up = Date.now(); toast('Segnalibro tolto.'); }
  else {
    const p = R.posInfo;
    const text = reader.textOf(p.c, Math.min(p.c + 160, p.end === Infinity ? p.c + 160 : p.end)).replace(/\s+/g, ' ').trim();
    R.meta.bookmarks.push({ id: uid(), s: p.s, c: p.c, text, at: Date.now(), up: Date.now() });
    toast('Segnalibro aggiunto.');
  }
  onPage(R.posInfo); saveMeta(); autoSync();
};

// ---------- evidenziazioni e note ----------
function placePop(rect) {
  const pop = $('#selpop'); pop.hidden = false;
  const w = pop.offsetWidth, h = pop.offsetHeight;
  let x = (rect.left + rect.right) / 2 - w / 2;
  x = Math.max(8, Math.min(innerWidth - w - 8, x));
  let y = rect.bottom + 12;
  if (y + h > innerHeight - 10) y = rect.top - h - 12;
  pop.style.left = x + 'px'; pop.style.top = Math.max(8, y) + 'px';
}
function showSel(s) {
  if (!s) { if (!R.editing) hideSel(); return; }
  R.sel = s; R.editing = null;
  $('#selpop [data-act=delete]').hidden = true;
  for (const d of document.querySelectorAll('#selpop .dot')) d.classList.remove('sel');
  placePop(s.rect);
}
function showSelForMark(id, rect) {
  const h = (R.meta.notes || []).find(n => n.id === id);
  if (!h) return;
  R.editing = h; R.sel = null;
  $('#selpop [data-act=delete]').hidden = false;
  for (const d of document.querySelectorAll('#selpop .dot')) d.classList.toggle('sel', d.dataset.color === (h.color || 'g'));
  placePop(rect);
}
function hideSel() { $('#selpop').hidden = true; R.sel = null; R.editing = null; }
function refreshMarks() { reader.setHighlights((R.meta.notes || []).filter(n => !n.lost)); saveMeta(); autoSync(); }

function addHighlight(color, note = '') {
  const s = R.sel; if (!s) return null;
  const h = { id: uid(), s: reader.spine, a: s.a, b: s.b, text: s.text.replace(/\s+/g, ' ').trim(), color, note, at: Date.now(), up: Date.now() };
  (R.meta.notes ||= []).push(h);
  reader.clearSelection();
  return h;
}
$('#selpop').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.color) {
    if (R.editing) { R.editing.color = b.dataset.color; R.editing.up = Date.now(); }
    else addHighlight(b.dataset.color);
    hideSel(); refreshMarks();
  } else if (b.dataset.act === 'copy') {
    const t = R.editing ? R.editing.text : R.sel?.text;
    navigator.clipboard?.writeText(t || '').then(() => toast('Testo copiato.'), () => toast('Copia non riuscita.'));
    reader.clearSelection(); hideSel();
  } else if (b.dataset.act === 'note') {
    const h = R.editing || addHighlight('g');
    hideSel();
    if (h) editNote(h);
  } else if (b.dataset.act === 'delete') {
    const h = R.editing; hideSel();
    if (h) { h.del = true; h.up = Date.now(); refreshMarks(); toast('Evidenziazione eliminata.'); }
  }
});

function editNote(h) {
  $('#noteQuote').textContent = h.text;
  $('#noteText').value = h.note || '';
  $('#noteDlg').hidden = false;
  setTimeout(() => $('#noteText').focus(), 50);
  $('#noteSave').onclick = () => { h.note = $('#noteText').value.trim(); h.up = Date.now(); $('#noteDlg').hidden = true; refreshMarks(); if (!$('#sheet').hidden && sheetKind === 'notes') showNotes(); };
  $('#noteCancel').onclick = () => { $('#noteDlg').hidden = true; refreshMarks(); };
}

// ---------- pannelli ----------
let sheetKind = '';
function openSheet(title, fill, kind = '') {
  sheetKind = kind;
  $('#sheetTitle').textContent = title;
  fill($('#sheetBody'));
  $('#sheet').hidden = false; $('#backdrop').hidden = false;
}
function closeSheet() { $('#sheet').hidden = true; $('#backdrop').hidden = true; sheetKind = ''; }
$('#sheetClose').onclick = closeSheet;
$('#backdrop').onclick = closeSheet;

$('#tocBtn').onclick = () => openSheet('Indice', body => {
  const toc = R.book.toc.length ? R.book.toc : R.book.spine.map((_, s) => ({ label: `Sezione ${s + 1}`, s, level: 1, frag: '' }));
  const cur = chapterLabel(reader.spine);
  body.innerHTML = `<div class="toc">${toc.map((t, i) => `<a data-i="${i}" class="l${Math.min(t.level, 3)}${t.label === cur && t.s === reader.spine ? ' cur' : ''}">${esc(t.label)}</a>`).join('')}</div>`;
  body.querySelectorAll('a').forEach(a => a.onclick = () => { const t = toc[a.dataset.i]; closeSheet(); setUi(false); reader.goTo(t.s, t.frag ? { frag: t.frag } : { page: 0 }); });
  body.querySelector('.cur')?.scrollIntoView({ block: 'center' });
});

let notesTab = 'note';
const COLORI = { g: 'giallo', v: 'verde', a: 'azzurro', r: 'rosa' };
function showNotes() {
  openSheet('Note e segnalibri', body => {
    const live = (R.meta.notes || []).filter(n => !n.del);
    const notes = live.filter(n => !n.lost).sort((x, y) => x.s - y.s || x.a - y.a);
    const lost = live.filter(n => n.lost);
    const marks = (R.meta.bookmarks || []).filter(n => !n.del).sort((x, y) => x.s - y.s || x.c - y.c);
    const ch = R.meta.changes;
    const nch = ch?.list?.length || 0;
    if (notesTab === 'cam' && !nch) notesTab = 'note';
    const list = notesTab === 'note' ? notes : notesTab === 'seg' ? marks : ch.list.map((c, i) => ({ ...c, id: 'c' + i }));
    const tab = (t, l) => `<button data-t="${t}" class="${notesTab === t ? 'on' : ''}">${l}</button>`;
    const item = n => notesTab === 'note'
      ? `<div class="quote ${n.color || 'g'}">${esc(n.text)}</div>${n.note ? `<div class="nota">${esc(n.note)}</div>` : ''}
        <div class="acts"><button data-a="nota">${n.note ? 'Modifica nota' : 'Aggiungi nota'}</button><button data-a="del">Elimina</button></div>`
      : notesTab === 'seg' ? `<div class="quote">${esc(n.text || '…')}</div><div class="acts"><button data-a="del">Elimina</button></div>`
      : `<div class="quote cam">${esc(n.t)}${n.t.length >= 140 ? '…' : ''}</div>`;
    const empty = { note: 'Nessuna evidenziazione. Tieni premuto su una parola, allarga la selezione e scegli un colore o «Nota».', seg: 'Nessun segnalibro. Tocca il nastrino in alto per segnare la pagina.', cam: '' }[notesTab];
    body.innerHTML = `<div class="tabs">${tab('note', `Note (${notes.length})`)}${tab('seg', `Segnalibri (${marks.length})`)}${nch ? tab('cam', `Cambiati (${nch})`) : ''}</div>
      ${notesTab === 'note' && notes.length ? `<div class="row-actions"><button class="btn primary" id="expDocx">Riporta nel manoscritto (.docx)</button><button class="btn" id="expTxt">File di testo</button>${navigator.share ? '<button class="btn" id="expShare">Condividi</button>' : ''}</div>
        <p class="muted">Il manoscritto Word torna con le tue note come commenti, al punto giusto.${R.hasDocx ? ' Uso il .docx da cui hai caricato il libro; <a href="#" id="expPick">scegline un altro</a> se nel frattempo l\'hai corretto.' : ' Ti chiederò di scegliere il file .docx.'}</p>` : ''}
      ${notesTab === 'cam' ? `<p class="muted">Rispetto alla versione caricata ${ago(ch.from) || 'prima'}: ${nch} ${nch === 1 ? 'paragrafo nuovo o ritoccato' : 'paragrafi nuovi o ritoccati'}${ch.removed ? `, ${ch.removed} ${ch.removed === 1 ? 'tolto' : 'tolti'}` : ''}. Nel testo sono segnati da una riga a sinistra.</p>
        <div class="row-actions"><button class="btn" id="camOff">Ho visto tutto, togli i segni</button></div>` : ''}
      <div class="list">${list.length ? list.map(n => `<div class="item" data-id="${n.id}">
        <div class="where"><span>${esc(chapterLabel(n.s))}</span><span>${n.at ? new Date(n.at).toLocaleDateString('it-IT') : ''}</span></div>${item(n)}</div>`).join('') : `<p class="muted">${empty}</p>`}</div>
      ${notesTab === 'note' && lost.length ? `<h3 class="lost-head">Non ritrovate nella nuova versione (${lost.length})</h3>
        <p class="muted">Il passo è stato riscritto o tolto. Le note restano qui finché non le elimini.</p>
        <div class="list">${lost.map(n => `<div class="item lost" data-id="${n.id}"><div class="quote ${n.color || 'g'}">${esc(n.text)}</div>${n.note ? `<div class="nota">${esc(n.note)}</div>` : ''}<div class="acts"><button data-a="del">Elimina</button></div></div>`).join('')}</div>` : ''}`;
    body.querySelectorAll('.tabs button').forEach(b => b.onclick = () => { notesTab = b.dataset.t; showNotes(); });
    body.querySelector('#expTxt')?.addEventListener('click', () => exportNotes(false));
    body.querySelector('#expShare')?.addEventListener('click', () => exportNotes(true));
    body.querySelector('#expDocx')?.addEventListener('click', () => exportDocx(false));
    body.querySelector('#expPick')?.addEventListener('click', e => { e.preventDefault(); exportDocx(true); });
    body.querySelector('#camOff')?.addEventListener('click', () => { R.meta.changes = { ...ch, at: Date.now(), list: [], removed: 0 }; reader.setChanges([]); saveMeta(); autoSync(); notesTab = 'note'; showNotes(); });
    body.querySelectorAll('.item').forEach(el => {
      const item = (el.classList.contains('lost') ? lost : list).find(n => n.id === el.dataset.id);
      el.onclick = e => {
        const a = e.target.closest('button')?.dataset.a;
        if (a === 'del') { item.del = true; item.up = Date.now(); refreshMarks(); onPage(R.posInfo); showNotes(); return; }
        if (a === 'nota') { editNote(item); return; }
        if (item.lost) return;
        closeSheet(); setUi(false); reader.goTo(item.s, { c: item.a ?? item.c });
      };
    });
  }, 'notes');
}
$('#notesBtn').onclick = showNotes;

function saveFile(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
function pickFile(accept) {
  return new Promise(res => {
    const i = document.createElement('input');
    i.type = 'file'; i.accept = accept;
    i.onchange = () => res(i.files[0] || null);
    i.addEventListener('cancel', () => res(null));
    i.click();
  });
}
async function originalDocx(id) {
  const f = await db.get('files', id);
  if (!f) return null;
  const z = await unzip(f.data);
  return z.has(ORIGINALE) ? (await z.bytes(ORIGINALE)).buffer : null;
}

// Le evidenziazioni e le note tornano nel manoscritto Word come commenti.
async function exportDocx(pick) {
  const meta = R.meta, book = R.book;
  let docx = pick ? null : await originalDocx(meta.id), name = meta.title;
  if (!docx) {
    const f = await pickFile('.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    if (!f) return;
    docx = await f.arrayBuffer(); name = f.name.replace(/\.docx$/i, '');
  }
  toast('Preparo il manoscritto con le note…', null, null, 20000);
  try {
    const { paras } = await readDocx(docx);
    const H = haystack(paras.map(p => p.text));
    const units = [];
    for (let s = 0; s < book.spine.length; s++) units.push((await book.chapter(s)).body.textContent);
    const notes = (meta.notes || []).filter(n => !n.del && !n.lost);
    const items = [];
    let missing = 0;
    for (const n of notes) {
      const loc = locate(H, anchorOf(units, n.s, n.a, n.b));
      if (!loc) { missing++; continue; }
      items.push({ p1: loc.u1, o1: loc.o1, p2: loc.u2, o2: loc.o2, text: n.note || `Evidenziato in ${COLORI[n.color || 'g']}.`, date: n.up || n.at });
    }
    if (!items.length) { toast('Non ho ritrovato nessun passo nel manoscritto: è proprio il file di questo libro?', null, null, 6000); return; }
    const { bytes, placed } = await docxWithComments(docx, items, settings.nome);
    saveFile(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), `${name} - note di lettura.docx`);
    toast(`Manoscritto pronto con ${placed} ${placed === 1 ? 'commento' : 'commenti'}.${missing ? ` ${missing} non ritrovati: il testo è cambiato.` : ''} È nella cartella dei download.`, null, null, 7000);
  } catch (e) { console.error(e); toast('Non sono riuscito a preparare il manoscritto: ' + e.message, null, null, 7000); }
}

function exportNotes(share) {
  const notes = (R.meta.notes || []).filter(n => !n.del && !n.lost).sort((x, y) => x.s - y.s || x.a - y.a);
  let out = `${R.meta.title}\n${R.meta.author}\nEvidenziazioni e note, ${new Date().toLocaleDateString('it-IT')}\n\n`;
  let last = '';
  for (const n of notes) {
    const c = chapterLabel(n.s);
    if (c !== last) { out += `\n${c}\n\n`; last = c; }
    out += `«${n.text}»\n`;
    if (n.note) out += `Nota: ${n.note}\n`;
    out += '\n';
  }
  if (share && navigator.share) { navigator.share({ title: `Note: ${R.meta.title}`, text: out }).catch(() => {}); return; }
  saveFile(new Blob([out], { type: 'text/plain;charset=utf-8' }), `${R.meta.title} - note.txt`);
}

$('#searchBtn').onclick = () => openSheet('Cerca nel libro', body => {
  body.innerHTML = `<form class="search-box"><input type="search" id="q" placeholder="Parola o frase" enterkeyhint="search"><button class="btn primary">Cerca</button></form><div id="hits" class="list"></div>`;
  const q = body.querySelector('#q'); setTimeout(() => q.focus(), 50);
  body.querySelector('form').onsubmit = async e => {
    e.preventDefault();
    const term = q.value.trim(); if (term.length < 2) return;
    const hitsEl = body.querySelector('#hits'); hitsEl.innerHTML = '<p class="muted">Cerco…</p>';
    const norm = s => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    const t = norm(term), hits = [];
    for (let s = 0; s < R.book.spine.length && hits.length < 200; s++) {
      const txt = (await R.book.chapter(s)).body.textContent, n = norm(txt);
      let i = n.indexOf(t);
      while (i >= 0 && hits.length < 200) { hits.push({ s, c: i, ctx: txt.slice(Math.max(0, i - 50), i), m: txt.slice(i, i + term.length), post: txt.slice(i + term.length, i + term.length + 60) }); i = n.indexOf(t, i + t.length); }
    }
    hitsEl.innerHTML = hits.length ? `<p class="muted">${hits.length}${hits.length === 200 ? '+' : ''} risultati</p>` + hits.map((h, k) => `<div class="item hit" data-k="${k}"><div class="where"><span>${esc(chapterLabel(h.s))}</span></div><div class="ctx">…${esc(h.ctx)}<b>${esc(h.m)}</b>${esc(h.post)}…</div></div>`).join('') : '<p class="muted">Nessun risultato.</p>';
    hitsEl.querySelectorAll('.hit').forEach(el => el.onclick = () => { const h = hits[el.dataset.k]; closeSheet(); setUi(false); reader.goTo(h.s, { c: h.c }); });
  };
});

$('#fontBtn').onclick = showLook;
function showLook() {
  openSheet('Carattere e aspetto', body => {
    const seg = (key, opts) => `<div class="seg" data-k="${key}">${opts.map(([v, l, st = '']) => `<button data-v="${v}" style="${st}" class="${String(settings[key]) === String(v) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    body.innerHTML = `
      <div class="set-group"><div class="lbl">Dimensione del testo</div>
        <div class="stepper"><button data-fs="-1" style="font-size:15px">A−</button><span class="val">${settings.fontSize} px</span><button data-fs="1" style="font-size:22px">A+</button></div></div>
      <div class="set-group"><div class="lbl">Carattere</div>${seg('font', [['serif', 'Georgia', 'font-family:Georgia,serif'], ['palatino', 'Palatino', 'font-family:Palatino Linotype,Book Antiqua,serif'], ['sans', 'Moderno', 'font-family:system-ui,sans-serif'], ['leggibile', 'Leggibile', 'font-family:Verdana,sans-serif']])}</div>
      <div class="set-group"><div class="lbl">Interlinea</div>${seg('lineHeight', [[1.35, 'Stretta'], [1.55, 'Normale'], [1.8, 'Ampia'], [2.05, 'Molto ampia']])}</div>
      <div class="set-group"><div class="lbl">Margini</div>${seg('margin', [['s', 'Stretti'], ['m', 'Normali'], ['l', 'Larghi']])}</div>
      <div class="set-group"><div class="lbl">Sfondo</div><div class="theme-sw" data-k="theme">
        ${[['bianco', '#fdfdfb', '#1a1a1a'], ['seppia', '#f4ecd8', '#4a3b2c'], ['notte', '#1f2023', '#cfcbc4'], ['nero', '#000', '#b9b5ae']].map(([v, bg, fg]) => `<button data-v="${v}" title="${v}" style="background:${bg};color:${fg}" class="${settings.theme === v ? 'on' : ''}">Aa</button>`).join('')}</div></div>
      <div class="set-group"><div class="lbl">Pagine affiancate (Fold aperto e PC)</div>${seg('columns', [['auto', 'Automatico'], [1, 'Una pagina'], [2, 'Due pagine']])}</div>
      <div class="set-group"><div class="lbl">Come si girano le pagine</div>${seg('turn', [['piega', 'Pagina che si piega'], ['scorri', 'Scorrimento'], ['no', 'Senza effetto']])}</div>
      ${voceDisponibile() ? `<div class="set-group"><div class="lbl">Voce per la lettura ad alta voce</div><select id="voiceSel">${vociItaliane().map(v => `<option value="${esc(v.voiceURI)}" ${v.voiceURI === (narr.voce()?.voiceURI) ? 'selected' : ''}>${esc(v.name.replace(/^(Microsoft|Google)\s+/, '').replace(/\s*-\s*Italian \(Italy\)/i, ''))}${v.localService ? '' : ' (online)'}</option>`).join('') || '<option>Nessuna voce italiana installata</option>'}</select></div>` : ''}
      <div class="set-group"><div class="lbl">Il tuo nome, per firmare i commenti nel Word</div><input id="nomeIn" class="text-in" value="${esc(settings.nome)}" placeholder="Se lo lasci vuoto, uso l'autore del documento" autocomplete="name"></div>
      <div class="set-group">
        <label class="switch">Testo giustificato <input type="checkbox" data-b="justify" ${settings.justify ? 'checked' : ''}></label>
        <label class="switch">Schermo sempre acceso mentre leggi <input type="checkbox" data-b="wake" ${settings.wake ? 'checked' : ''}></label>
        <label class="switch">Segna i passi cambiati nell'ultima versione <input type="checkbox" data-b="showChanges" ${settings.showChanges ? 'checked' : ''}></label>
      </div>`;
    body.querySelectorAll('[data-fs]').forEach(b => b.onclick = () => { settings.fontSize = Math.max(12, Math.min(40, settings.fontSize + Number(b.dataset.fs))); changed(); });
    body.querySelectorAll('[data-k] button').forEach(b => b.onclick = () => {
      const k = b.parentElement.dataset.k; let v = b.dataset.v;
      if (k === 'lineHeight' || (k === 'columns' && v !== 'auto')) v = Number(v);
      settings[k] = v; changed();
    });
    body.querySelectorAll('[data-b]').forEach(c => c.onchange = () => { settings[c.dataset.b] = c.checked; changed(); });
    body.querySelector('#nomeIn').onchange = e => { settings.nome = e.target.value.trim(); saveSettings(); };
    const vs = body.querySelector('#voiceSel');
    if (vs) vs.onchange = () => { settings.ttsVoice = vs.value; saveSettings(); if (narr.state === 'legge') narr.parla(); };
  });
  function changed() { saveSettings(); applyTheme(); reader.relayout(); if (R.meta) reader.setChanges(settings.showChanges ? R.meta.changes?.list || [] : []); keepAwake(!!R.book); const top = $('#sheetBody').scrollTop; showLook(); $('#sheetBody').scrollTop = top; }
}

// ---------- sincronizzazione ----------
let autoT;
function autoSync(now = false) {
  if (!sync.enabled() || !sync.hasToken()) { updateSyncChip(); return; }
  clearTimeout(autoT);
  autoT = setTimeout(() => runSync(true), now ? 0 : 15000);
}
async function runSync(quiet = false) {
  if (!sync.enabled()) return;
  updateSyncChip('busy');
  try {
    const { changed } = await sync.run();
    if (changed.length) { if (!R.book) renderLibrary(); else checkRemotePos(); }
    updateSyncChip();
    if (!quiet) toast('Sincronizzato.');
  } catch (e) {
    updateSyncChip();
    if (!quiet) toast(e instanceof AuthNeeded ? 'Tocca «Sincronizza» per ricollegare Google Drive.' : e.message);
  }
}
async function checkRemotePos() {
  if (!R.meta) return;
  const m = await db.get('meta', R.meta.id);
  if (!m) return;
  // note e segnalibri arrivati dall'altro dispositivo
  const sig = x => JSON.stringify((x || []).map(n => [n.id, n.up]));
  if (sig(m.notes) !== sig(R.meta.notes) || sig(m.bookmarks) !== sig(R.meta.bookmarks)) {
    R.meta.notes = m.notes; R.meta.bookmarks = m.bookmarks; reader.setHighlights((R.meta.notes || []).filter(n => !n.lost));
  }
  if ((m.changes?.at || 0) !== (R.meta.changes?.at || 0)) { R.meta.changes = m.changes; reader.setChanges(settings.showChanges ? m.changes?.list || [] : []); }
  const p = m.pos;
  if (p && p.at > (R.lastLocalAt || 0) + 1000 && p.dev !== sync.device() && (p.s !== R.posInfo?.s || p.c < R.posInfo.c || p.c >= R.posInfo.end)) {
    toast(`Su ${p.dev} sei arrivato al ${Math.round((p.pct || 0) * 100)}%.`, 'Vai lì', () => reader.goTo(p.s, { c: p.c }));
  }
}
function updateSyncChip(state) {
  const chip = $('#syncBtn'), lab = $('#syncLabel');
  chip.classList.remove('ok', 'warn', 'busy');
  if (state === 'busy') { chip.classList.add('busy'); lab.textContent = 'Sincronizzo…'; return; }
  if (!sync.enabled()) { lab.textContent = 'Sincronizza'; return; }
  if (sync.hasToken()) { chip.classList.add('ok'); lab.textContent = sync.lastSync() ? `Sincronizzato ${ago(sync.lastSync())}` : 'Collegato'; }
  else { chip.classList.add('warn'); lab.textContent = 'Tocca per sincronizzare'; }
}
$('#syncBtn').onclick = () => {
  if (sync.enabled() && sync.client && !sync.hasToken()) {
    sync.requestToken().then(() => runSync()).catch(e => toast(e.message));
    return;
  }
  if (sync.enabled() && sync.hasToken()) { showSyncPanel(); runSync(); return; }
  showSyncPanel();
};

function showSyncPanel() {
  if (sync.clientId()) sync.loadGoogle().catch(() => {});
  openSheet('Sincronizzazione', body => {
    const on = sync.enabled();
    body.innerHTML = `
      <p class="muted">Il punto di lettura, le note, i segnalibri e i libri passano da soli fra il telefono e il PC, attraverso il tuo Google Drive. Sono salvati in una cartella nascosta riservata a questa app: l'app non vede gli altri file del Drive.</p>
      <p><b>Stato:</b> ${on ? (sync.hasToken() ? 'collegato' : 'collegato, da riattivare con un tocco') : 'non collegato'}${sync.lastSync() ? ` · ultima sincronizzazione ${ago(sync.lastSync())}` : ''}</p>
      <label class="field">Nome di questo dispositivo<input id="devName" value="${esc(sync.device())}" placeholder="Es. Fold, PC"></label>
      ${window.LETTORE_CONFIG?.googleClientId ? '<details class="adv"><summary>Impostazioni avanzate (non servono)</summary>' : ''}
      <label class="field">ID client Google (si crea una volta, vedi istruzioni)<input id="cid" value="${esc(sync.clientId())}" placeholder="xxxxxxxx.apps.googleusercontent.com" autocomplete="off" spellcheck="false"></label>
      ${window.LETTORE_CONFIG?.googleClientId ? '</details>' : ''}
      <div class="row-actions">
        <button class="btn primary" id="connect">${on ? 'Sincronizza ora' : 'Collega Google Drive'}</button>
        ${on ? '<button class="btn" id="disc">Scollega</button>' : ''}
      </div>`;
    body.querySelector('#devName').onchange = e => sync.setCfg({ device: e.target.value.trim() || sync.device() });
    body.querySelector('#cid').onchange = e => { sync.setCfg({ clientId: e.target.value.trim() }); sync.client = null; sync.gis = null; sync.loadGoogle().catch(err => toast(err.message)); };
    body.querySelector('#connect').onclick = async () => {
      const cid = body.querySelector('#cid').value.trim();
      if (!cid) { toast("Inserisci prima l'ID client Google."); return; }
      if (cid !== sync.cfg().clientId) { sync.setCfg({ clientId: cid }); sync.client = null; sync.gis = null; }
      if (!sync.client) { try { await sync.loadGoogle(); } catch (e) { toast(e.message); return; } toast('Google è pronto: tocca di nuovo il pulsante.'); return; }
      try {
        if (!sync.hasToken()) await sync.requestToken(!on);
        sync.setCfg({ enabled: true });
        closeSheet(); await runSync();
      } catch (e) { toast(e.message); }
    };
    body.querySelector('#disc')?.addEventListener('click', () => { sync.disconnect(); closeSheet(); updateSyncChip(); toast('Sincronizzazione disattivata su questo dispositivo.'); });
  });
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { saveMeta(); if (sync.enabled() && sync.hasToken()) runSync(true); keepAwake(false); }
  else { if (R.book) keepAwake(true); if (sync.enabled() && sync.hasToken()) runSync(true); else updateSyncChip(); }
});

// ---------- avvio ----------
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
renderLibrary();
updateSyncChip();
if (sync.enabled()) { sync.loadGoogle().catch(() => {}); if (sync.hasToken()) runSync(true); }
setInterval(updateSyncChip, 60000);
