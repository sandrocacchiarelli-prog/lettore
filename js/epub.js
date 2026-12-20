// Apertura di un EPUB: metadati, ordine di lettura (spine), indice, capitoli.
import { unzip } from './zip.js';

const XLINK = 'http://www.w3.org/1999/xlink';
const OPS = 'http://www.idpf.org/2007/ops';

function parse(text, type = 'application/xhtml+xml') {
  const d = new DOMParser().parseFromString(text, type);
  if (d.getElementsByTagName('parsererror').length) return null;
  return d;
}
// percorso relativo -> percorso dentro lo zip
export function resolvePath(from, href) {
  const u = new URL(href, 'http://x/' + from.split('/').map(encodeURIComponent).join('/'));
  return decodeURIComponent(u.pathname.slice(1));
}
const tags = (node, name) => [...node.getElementsByTagNameNS('*', name)];
const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp' };

function cleanCss(css) {
  return css.replace(/@font-face\s*{[^}]*}/gi, '').replace(/@import[^;]+;/gi, '');
}

export async function openEpub(buffer) {
  const zip = await unzip(buffer);
  const container = parse(await zip.text('META-INF/container.xml'), 'application/xml');
  if (!container) throw new Error('EPUB non valido (container).');
  const opfPath = tags(container, 'rootfile')[0].getAttribute('full-path');
  const opf = parse(await zip.text(opfPath), 'application/xml');
  if (!opf) throw new Error('EPUB non valido (OPF).');

  const md = name => (tags(opf, name)[0]?.textContent || '').trim();
  const title = md('title') || 'Senza titolo';
  const author = md('creator');

  const manifest = {};
  for (const it of tags(opf, 'item')) {
    manifest[it.getAttribute('id')] = {
      href: resolvePath(opfPath, it.getAttribute('href')),
      type: it.getAttribute('media-type') || '',
      props: (it.getAttribute('properties') || '').split(/\s+/)
    };
  }
  const spineEl = tags(opf, 'spine')[0];
  const spine = [];
  for (const ir of tags(spineEl, 'itemref')) {
    if (ir.getAttribute('linear') === 'no') continue;
    const m = manifest[ir.getAttribute('idref')];
    if (m && /x?html/.test(m.type)) spine.push(m.href);
  }

  // Indice
  const toc = [];
  const addEntry = (label, href, base, level) => {
    if (!href) return;
    const [p, frag] = href.split('#');
    const path = p ? resolvePath(base, p) : base;
    const s = spine.indexOf(path);
    if (s >= 0 && label) toc.push({ label: label.replace(/\s+/g, ' ').trim(), s, frag: frag ? decodeURIComponent(frag) : '', level });
  };
  const navItem = Object.values(manifest).find(m => m.props.includes('nav'));
  if (navItem && zip.has(navItem.href)) {
    const t = await zip.text(navItem.href);
    const d = parse(t) || new DOMParser().parseFromString(t, 'text/html');
    const navs = tags(d, 'nav');
    const nav = navs.find(n => (n.getAttributeNS(OPS, 'type') || n.getAttribute('epub:type') || '').includes('toc')) || navs[0];
    const walk = (ol, level) => {
      for (const li of [...ol.children].filter(c => c.localName === 'li')) {
        const a = [...li.children].find(c => c.localName === 'a' || c.localName === 'span');
        if (a) addEntry(a.textContent, a.getAttribute('href'), navItem.href, level);
        const sub = [...li.children].find(c => c.localName === 'ol');
        if (sub) walk(sub, level + 1);
      }
    };
    const ol = nav && [...nav.children].find(c => c.localName === 'ol');
    if (ol) walk(ol, 1);
  }
  if (!toc.length) {
    const ncxId = spineEl.getAttribute('toc');
    const ncx = (ncxId && manifest[ncxId]) || Object.values(manifest).find(m => m.type === 'application/x-dtbncx+xml');
    if (ncx && zip.has(ncx.href)) {
      const d = parse(await zip.text(ncx.href), 'application/xml');
      const walk = (parent, level) => {
        for (const np of [...parent.children].filter(c => c.localName === 'navPoint')) {
          const label = tags(np, 'text')[0]?.textContent || '';
          const src = tags(np, 'content')[0]?.getAttribute('src');
          addEntry(label, src, ncx.href, level);
          walk(np, level + 1);
        }
      };
      const map = d && tags(d, 'navMap')[0];
      if (map) walk(map, 1);
    }
  }

  const blobs = new Map();
  async function blobUrl(path) {
    if (blobs.has(path)) return blobs.get(path);
    if (!zip.has(path)) return '';
    const ext = path.split('.').pop().toLowerCase();
    const url = URL.createObjectURL(new Blob([await zip.bytes(path)], { type: MIME[ext] || 'application/octet-stream' }));
    blobs.set(path, url);
    return url;
  }

  async function chapter(i) {
    const href = spine[i];
    const text = await zip.text(href);
    const d = parse(text) || new DOMParser().parseFromString(text, 'text/html');
    const body = tags(d, 'body')[0] || d.documentElement;
    let css = '';
    for (const l of tags(d, 'link')) {
      if (!(l.getAttribute('rel') || '').includes('stylesheet')) continue;
      const p = resolvePath(href, l.getAttribute('href'));
      if (zip.has(p)) css += cleanCss(await zip.text(p)) + '\n';
    }
    for (const s of tags(d, 'style')) css += cleanCss(s.textContent) + '\n';
    for (const sc of tags(body, 'script')) sc.remove();
    for (const img of tags(body, 'img')) {
      const src = img.getAttribute('src');
      if (src && !/^(data|blob|https?):/.test(src)) img.setAttribute('src', await blobUrl(resolvePath(href, src)));
    }
    for (const im of tags(body, 'image')) {
      const h = im.getAttributeNS(XLINK, 'href') || im.getAttribute('href');
      if (h && !/^(data|blob|https?):/.test(h)) { const u = await blobUrl(resolvePath(href, h)); im.setAttributeNS(XLINK, 'xlink:href', u); im.setAttribute('href', u); }
    }
    return { body, css, href, bodyClass: body.getAttribute('class') || '' };
  }

  // Lunghezza in caratteri di ogni capitolo: serve per la percentuale letta.
  async function lengths() {
    const out = [];
    for (let i = 0; i < spine.length; i++) out.push((await chapter(i)).body.textContent.length);
    return out;
  }

  function close() { for (const u of blobs.values()) URL.revokeObjectURL(u); blobs.clear(); }

  return { title, author, spine, toc, chapter, lengths, close, resolve: resolvePath };
}

export async function bookId(buffer) {
  const h = await crypto.subtle.digest('SHA-256', buffer);
  return [...new Uint8Array(h)].slice(0, 12).map(b => b.toString(16).padStart(2, '0')).join('');
}
