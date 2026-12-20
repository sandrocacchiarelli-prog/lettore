// Sincronizzazione tramite Google Drive, nella cartella nascosta riservata all'app
// (appDataFolder): non vede né tocca gli altri file del tuo Drive.
// Dentro ci sono "stato.json" (posizioni, note, segnalibri) e una copia di ogni libro.
import { db, alive } from './db.js';

const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const LS = 'lettore.sync';

export class AuthNeeded extends Error { constructor() { super('Serve ricollegare Google Drive.'); } }

const cfg = () => { try { return JSON.parse(localStorage.getItem(LS) || '{}'); } catch { return {}; } };
const setCfg = p => localStorage.setItem(LS, JSON.stringify({ ...cfg(), ...p }));

export const sync = {
  cfg, setCfg,
  clientId: () => cfg().clientId || window.LETTORE_CONFIG?.googleClientId || '',
  enabled: () => !!cfg().enabled && !!sync.clientId(),
  hasToken: () => { const c = cfg(); return !!c.token && c.exp > Date.now() + 30000; },
  device: () => cfg().device || (/Android|Mobile/i.test(navigator.userAgent) ? 'Telefono' : 'PC'),
  lastSync: () => cfg().last || 0,

  gis: null, client: null, waiters: [],
  loadGoogle() {
    if (!this.gis) this.gis = new Promise((res, rej) => {
      if (window.google?.accounts?.oauth2) return res();
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
      s.onload = () => res();
      s.onerror = () => { this.gis = null; rej(new Error('Non riesco a raggiungere Google: sei offline?')); };
      document.head.append(s);
    }).then(() => this.initClient());
    return this.gis;
  },
  initClient() {
    if (this.client && this.clientFor === this.clientId()) return;
    this.clientFor = this.clientId();
    this.client = google.accounts.oauth2.initTokenClient({
      client_id: this.clientId(), scope: SCOPE,
      callback: r => {
        if (r.error) return this.flush(new Error('Accesso non concesso: ' + r.error));
        setCfg({ token: r.access_token, exp: Date.now() + (Number(r.expires_in) - 60) * 1000, enabled: true });
        this.flush(null);
      },
      error_callback: e => this.flush(new Error(e?.type === 'popup_closed' ? 'Finestra di Google chiusa.' : 'Accesso a Google non riuscito.'))
    });
  },
  flush(err) { const w = this.waiters; this.waiters = []; w.forEach(f => f(err)); },
  // Va chiamata dentro un tocco/clic dell'utente (Google apre una finestrella).
  requestToken(consent = false) {
    if (!this.client) return Promise.reject(new Error('Google non è ancora pronto, riprova tra un attimo.'));
    return new Promise((res, rej) => {
      this.waiters.push(e => e ? rej(e) : res());
      this.client.requestAccessToken({ prompt: consent ? 'consent' : '' });
    });
  },
  disconnect() {
    const t = cfg().token;
    if (t && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(t, () => {});
    setCfg({ token: '', exp: 0, enabled: false });
  },

  // ---------- Drive ----------
  async api(url, opts = {}) {
    if (!this.hasToken()) throw new AuthNeeded();
    const r = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + cfg().token } });
    if (r.status === 401) { setCfg({ token: '', exp: 0 }); throw new AuthNeeded(); }
    if (!r.ok) throw new Error(`Google Drive ha risposto ${r.status}`);
    return r;
  },
  async list() {
    const out = []; let page = '';
    do {
      const r = await this.api(`${API}/files?spaces=appDataFolder&pageSize=1000&fields=nextPageToken,files(id,name,modifiedTime)${page ? '&pageToken=' + page : ''}`);
      const j = await r.json(); out.push(...j.files); page = j.nextPageToken;
    } while (page);
    return out;
  },
  async create(name, data, type) {
    const boundary = 'lettore' + Math.random().toString(36).slice(2);
    const meta = JSON.stringify({ name, parents: ['appDataFolder'] });
    const body = new Blob([
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n`,
      `--${boundary}\r\nContent-Type: ${type}\r\n\r\n`, data, `\r\n--${boundary}--`
    ]);
    await this.api(`${UPLOAD}/files?uploadType=multipart&fields=id`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body });
  },
  async update(id, data, type) {
    await this.api(`${UPLOAD}/files/${id}?uploadType=media&fields=id`, { method: 'PATCH', headers: { 'Content-Type': type }, body: data });
  },
  download: (id) => sync.api(`${API}/files/${id}?alt=media`),
  remove: (id) => sync.api(`${API}/files/${id}`, { method: 'DELETE' }),

  // ---------- sincronizzazione ----------
  running: null,
  run() { if (!this.running) this.running = this.doSync().finally(() => { this.running = null; }); return this.running; },

  async doSync() {
    const files = await this.list();
    const byName = new Map(files.map(f => [f.name, f]));
    const stateFile = byName.get('stato.json');
    let remote = { books: {} };
    if (stateFile) { try { remote = await (await this.download(stateFile.id)).json(); } catch { remote = { books: {} }; } }
    remote.books ||= {};
    const locals = new Map((await db.all('meta')).map(m => [m.id, m]));
    const localFiles = new Set(await db.keys('files'));
    const ids = new Set([...locals.keys(), ...Object.keys(remote.books)]);
    const merged = {}, changed = [];
    for (const id of ids) {
      const l = locals.get(id), r = remote.books[id];
      const m = mergeBook(id, l, r);
      merged[id] = m;
      if (!l || JSON.stringify(shared(l)) !== JSON.stringify(m)) { await db.put('meta', { ...(l || {}), ...m }); changed.push(id); }
      const fname = `libro-${id}.epub`, rf = byName.get(fname);
      if (alive(m)) {
        if (!localFiles.has(id) && rf) {
          const buf = await (await this.download(rf.id)).arrayBuffer();
          await db.put('files', { id, data: buf }); changed.push(id);
        } else if (localFiles.has(id) && !rf) {
          const f = await db.get('files', id);
          await this.create(fname, f.data, 'application/epub+zip');
        }
      } else {
        if (localFiles.has(id)) await db.del('files', id);
        if (rf) await this.remove(rf.id);
      }
    }
    const body = JSON.stringify({ v: 1, updated: Date.now(), books: merged });
    if (stateFile) await this.update(stateFile.id, body, 'application/json');
    else await this.create('stato.json', body, 'application/json');
    setCfg({ last: Date.now() });
    return { changed: [...new Set(changed)] };
  }
};

// Campi condivisi fra i dispositivi (le lunghezze dei capitoli restano locali)
function shared(m) {
  return {
    id: m.id, title: m.title || '', author: m.author || '', size: m.size || 0,
    added: m.added || 0, deleted: m.deleted || 0, lastOpen: m.lastOpen || 0,
    pos: m.pos || null, notes: m.notes || [], bookmarks: m.bookmarks || [], changes: m.changes || null
  };
}
function mergeList(a = [], b = []) {
  const map = new Map();
  for (const x of [...a, ...b]) { const y = map.get(x.id); if (!y || (x.up || 0) > (y.up || 0)) map.set(x.id, x); }
  return [...map.values()].sort((x, y) => (x.s - y.s) || ((x.a ?? x.c) - (y.a ?? y.c)));
}
function mergeBook(id, l, r) {
  const a = l ? shared(l) : {}, b = r ? shared({ id, ...r }) : {};
  const newer = (x, y) => !x ? (y || null) : !y ? x : ((y.at || 0) > (x.at || 0) ? y : x);
  return {
    id, title: a.title || b.title || '', author: a.author || b.author || '', size: a.size || b.size || 0,
    added: Math.max(a.added || 0, b.added || 0), deleted: Math.max(a.deleted || 0, b.deleted || 0),
    lastOpen: Math.max(a.lastOpen || 0, b.lastOpen || 0),
    pos: newer(a.pos, b.pos), notes: mergeList(a.notes, b.notes), bookmarks: mergeList(a.bookmarks, b.bookmarks),
    changes: newer(a.changes, b.changes)
  };
}
