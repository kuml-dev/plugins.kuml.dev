// Test helper: builds ZIP files byte by byte, including deliberately wrong ones.
import { crc32, deflateRawSync } from 'node:zlib';

const u16 = (n) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
};
const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
};

/**
 * entries: { name, data, method, descriptor, flags, extra, localExtra, local: {..}, central: {..}, hidden, raw }
 * "local"/"central" override header values; "hidden" omits the entry from the central directory.
 */
export function zip(entries, { prefix = Buffer.alloc(0), suffix = Buffer.alloc(0), end = {} } = {}) {
  const parts = [prefix];
  const directory = [];
  let offset = prefix.length;
  let listed = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf-8');
    const data = Buffer.from(e.data ?? '');
    const method = e.method ?? 0;
    const raw = e.raw ?? (method === 8 ? deflateRawSync(data) : data);
    const flags = e.flags ?? (e.descriptor ? 0x8 : 0);
    const values = { flags, method, crc: crc32(data), csize: raw.length, usize: data.length };
    const local = { ...values, ...(e.descriptor ? { crc: 0, csize: 0, usize: 0 } : {}), name, ...e.local };
    const localExtra = e.localExtra ?? e.extra ?? Buffer.alloc(0);
    const head = Buffer.concat([
      u32(0x04034b50), u16(20), u16(local.flags), u16(local.method), u32(0),
      u32(local.crc), u32(local.csize), u32(local.usize), u16(local.name.length), u16(localExtra.length),
      local.name, localExtra,
    ]);
    const descriptor = e.descriptor
      ? Buffer.concat([u32(0x08074b50), u32(values.crc), u32(values.csize), u32(values.usize)])
      : Buffer.alloc(0);
    const record = Buffer.concat([head, raw, descriptor]);
    parts.push(record);
    if (!e.hidden) {
      const central = { ...values, offset, ...e.central };
      const extra = e.extra ?? Buffer.alloc(0);
      directory.push(Buffer.concat([
        u32(0x02014b50), u16(20), u16(20), u16(central.flags), u16(central.method), u32(0),
        u32(central.crc), u32(central.csize), u32(central.usize), u16(name.length), u16(extra.length),
        u16(0), u16(0), u16(0), u32(0), u32(central.offset), name, extra,
      ]));
      listed++;
    }
    offset += record.length;
  }
  const cd = Buffer.concat(directory);
  const eocd = Buffer.concat([
    u32(0x06054b50), u16(end.disk ?? 0), u16(0), u16(end.count ?? listed), u16(end.count ?? listed),
    u32(end.size ?? cd.length), u32(end.offset ?? offset), u16(end.commentLength ?? 0),
  ]);
  return Buffer.concat([...parts, cd, eocd, suffix]);
}
