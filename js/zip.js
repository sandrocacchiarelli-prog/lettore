// Lettura di archivi ZIP (gli EPUB sono ZIP) senza librerie esterne.
export async function unzip(buffer) {
  const u8 = new Uint8Array(buffer);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Il file non è un EPUB valido.');
  const count = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  const entries = new Map();
  const utf8 = new TextDecoder('utf-8');
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(off, true) !== 0x02014b50) break;
    const method = dv.getUint16(off + 10, true);
    const csize = dv.getUint32(off + 20, true);
    const nlen = dv.getUint16(off + 28, true), xlen = dv.getUint16(off + 30, true), clen = dv.getUint16(off + 32, true);
    const local = dv.getUint32(off + 42, true);
    const name = utf8.decode(u8.subarray(off + 46, off + 46 + nlen));
    entries.set(name, { method, csize, local });
    off += 46 + nlen + xlen + clen;
  }
  const lower = new Map([...entries.keys()].map(k => [k.toLowerCase(), k]));
  const find = name => entries.has(name) ? name : lower.get(name.toLowerCase());

  return {
    names: [...entries.keys()],
    has: name => !!find(name),
    async bytes(name) {
      const key = find(name);
      if (!key) throw new Error('Manca nel file: ' + name);
      const e = entries.get(key);
      const lo = e.local;
      const start = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true);
      const data = u8.subarray(start, start + e.csize);
      if (e.method === 0) return data.slice();
      if (e.method === 8) {
        const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        return new Uint8Array(await new Response(stream).arrayBuffer());
      }
      throw new Error('Compressione non supportata in ' + name);
    },
    async text(name) { return utf8.decode(await this.bytes(name)); }
  };
}
