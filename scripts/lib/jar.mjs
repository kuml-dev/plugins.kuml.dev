/**
 * Reads kuml-plugin.json from a JAR held in memory. Nothing is written to disk and nothing
 * is executed.
 *
 * Only a strict subset of ZIP is accepted, so that no other reader can see different content:
 * one disk, no ZIP64, no encryption, stored or deflate, local headers back to back from
 * offset 0 up to the central directory and identical to it, every entry inflated and checked.
 */
import { crc32, inflateRawSync } from 'node:zlib';
import { CheckError } from './check-error.mjs';

export const JAR_LIMITS = { maxEntries: 50000, maxTotalSize: 256 * 2 ** 20, maxManifestSize: 2 ** 20 };

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const DESCRIPTOR = 0x08074b50;
const ZIP64_LOCATOR = 0x07064b50;
const ALLOWED_FLAGS = 0x2 | 0x4 | 0x8 | 0x800;
const MANIFEST = 'kuml-plugin.json';
const VERSIONED_MANIFEST = /^META-INF\/versions\/[^/]+\/kuml-plugin\.json\/?$/i;

const REBUILD = 'build the JAR with the standard Gradle or JDK jar tooling and publish it under a new version.';
const MANIFEST_FIX = 'put exactly one kuml-plugin.json at the root of the JAR and publish it under a new version.';

const broken = (reason) => new CheckError('ZIP_INVALID', `the artefact is not an acceptable JAR: ${reason}`, REBUILD);
const overLimit = (reason) => new CheckError('ZIP_LIMIT', `the artefact exceeds a limit: ${reason}`, REBUILD);

function checkExtra(extra) {
  let pos = 0;
  while (pos < extra.length) {
    if (pos + 4 > extra.length) throw broken('malformed extra field');
    const id = extra.readUInt16LE(pos);
    pos += 4 + extra.readUInt16LE(pos + 2);
    if (id === 0x0001) throw broken('ZIP64 is not supported');
  }
  if (pos !== extra.length) throw broken('malformed extra field');
}

function readCentralDirectory(buffer, limits) {
  if (buffer.length < 26 || buffer.readUInt32LE(0) !== LOCAL) throw broken('it does not start with a local file header');
  const end = buffer.length - 22;
  if (buffer.readUInt32LE(end) !== END || buffer.readUInt16LE(end + 20) !== 0) {
    throw broken('no end of central directory record at the end of the file');
  }
  const onDisk = buffer.readUInt16LE(end + 8);
  const total = buffer.readUInt16LE(end + 10);
  const size = buffer.readUInt32LE(end + 12);
  const offset = buffer.readUInt32LE(end + 16);
  if (buffer.readUInt16LE(end + 4) !== 0 || buffer.readUInt16LE(end + 6) !== 0 || onDisk !== total) {
    throw broken('split archives are not supported');
  }
  if (total === 0xffff || size === 0xffffffff || offset === 0xffffffff) throw broken('ZIP64 is not supported');
  if (end >= 20 && buffer.readUInt32LE(end - 20) === ZIP64_LOCATOR) throw broken('ZIP64 is not supported');
  if (offset + size !== end) throw broken('the central directory does not end at the end record');
  // Before anything is allocated per entry.
  if (total > limits.maxEntries) throw overLimit(`more than ${limits.maxEntries} entries`);

  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const names = new Set();
  const entries = [];
  let pos = offset;
  let totalSize = 0;
  for (let i = 0; i < total; i++) {
    if (pos + 46 > end || buffer.readUInt32LE(pos) !== CENTRAL) throw broken('malformed central directory');
    const nameLength = buffer.readUInt16LE(pos + 28);
    const extraLength = buffer.readUInt16LE(pos + 30);
    const commentLength = buffer.readUInt16LE(pos + 32);
    const next = pos + 46 + nameLength + extraLength + commentLength;
    if (next > end) throw broken('malformed central directory');
    const entry = {
      flags: buffer.readUInt16LE(pos + 8),
      method: buffer.readUInt16LE(pos + 10),
      crc: buffer.readUInt32LE(pos + 16),
      compressedSize: buffer.readUInt32LE(pos + 20),
      size: buffer.readUInt32LE(pos + 24),
      offset: buffer.readUInt32LE(pos + 42),
      rawName: buffer.subarray(pos + 46, pos + 46 + nameLength),
    };
    if (entry.flags & ~ALLOWED_FLAGS) throw broken('encrypted or otherwise unsupported entry');
    if (entry.method !== 0 && entry.method !== 8) throw broken('unsupported compression method');
    if ([entry.compressedSize, entry.size, entry.offset].includes(0xffffffff)) throw broken('ZIP64 is not supported');
    if (buffer.readUInt16LE(pos + 34) !== 0) throw broken('split archives are not supported');
    checkExtra(buffer.subarray(pos + 46 + nameLength, pos + 46 + nameLength + extraLength));
    try {
      entry.name = decoder.decode(entry.rawName);
    } catch {
      throw broken('an entry name is not valid UTF-8');
    }
    const lower = entry.name.toLowerCase();
    if (names.has(entry.name)) {
      if (entry.name === MANIFEST) {
        throw new CheckError('MANIFEST_DUPLICATE', 'the JAR contains kuml-plugin.json more than once', MANIFEST_FIX);
      }
      throw broken('duplicate entry name');
    }
    names.add(entry.name);
    if (lower === `${MANIFEST}/` || VERSIONED_MANIFEST.test(entry.name)) {
      throw new CheckError('MANIFEST_DUPLICATE', 'the JAR contains a second, shadowing kuml-plugin.json', MANIFEST_FIX);
    }
    totalSize += entry.size;
    entries.push(entry);
    pos = next;
  }
  if (pos !== end) throw broken('the central directory has trailing bytes');
  // Declared sizes, checked before anything is inflated; inflate is capped at the declared size.
  if (totalSize > limits.maxTotalSize) throw overLimit(`more than ${limits.maxTotalSize} bytes uncompressed`);
  return { entries, offset };
}

/** Checks the local header of an entry; returns where its data starts and where the next header starts. */
function readLocal(buffer, entry, limit) {
  const at = entry.offset;
  if (at + 30 > limit || buffer.readUInt32LE(at) !== LOCAL) throw broken('malformed local file header');
  const nameLength = buffer.readUInt16LE(at + 26);
  const extraLength = buffer.readUInt16LE(at + 28);
  const start = at + 30 + nameLength + extraLength;
  if (start + entry.compressedSize > limit) throw broken('an entry reaches into the central directory');
  if (
    buffer.readUInt16LE(at + 6) !== entry.flags ||
    buffer.readUInt16LE(at + 8) !== entry.method ||
    !buffer.subarray(at + 30, at + 30 + nameLength).equals(entry.rawName)
  ) {
    throw broken('local header and central directory differ');
  }
  checkExtra(buffer.subarray(at + 30 + nameLength, start));

  const local = [buffer.readUInt32LE(at + 14), buffer.readUInt32LE(at + 18), buffer.readUInt32LE(at + 22)];
  const central = [entry.crc, entry.compressedSize, entry.size];
  let next = start + entry.compressedSize;
  if (entry.flags & 0x8) {
    if (entry.method !== 8) throw broken('data descriptor on a stored entry');
    if (!local.every((value, i) => value === 0 || value === central[i])) {
      throw broken('local header and central directory differ');
    }
    if (next + 16 > limit || buffer.readUInt32LE(next) !== DESCRIPTOR) throw broken('data descriptor missing');
    if (!central.every((value, i) => buffer.readUInt32LE(next + 4 + 4 * i) === value)) {
      throw broken('data descriptor and central directory differ');
    }
    next += 16;
  } else if (!local.every((value, i) => value === central[i])) {
    throw broken('local header and central directory differ');
  }
  return { start, next };
}

function content(buffer, entry, start) {
  const raw = buffer.subarray(start, start + entry.compressedSize);
  let data = raw;
  if (entry.method === 8) {
    let result;
    try {
      // maxOutputLength 0 is invalid, hence at least 1; the length is compared below.
      result = inflateRawSync(raw, { info: true, maxOutputLength: Math.max(1, entry.size) });
    } catch {
      throw broken('an entry cannot be inflated to its declared size');
    }
    if (result.engine.bytesWritten !== entry.compressedSize) throw broken('compressed data ends early');
    data = result.buffer;
  }
  if (data.length !== entry.size) throw broken('an entry does not have its declared size');
  if (crc32(data) !== entry.crc) throw broken('CRC mismatch');
  return data;
}

function parseManifest(data) {
  const invalid = (reason) => new CheckError('MANIFEST_INVALID', `kuml-plugin.json inside the JAR ${reason}`, MANIFEST_FIX);
  if (data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf) throw invalid('starts with a byte order mark');
  let value;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
  } catch {
    throw invalid('is not valid UTF-8 JSON');
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw invalid('is not a JSON object');
  return value;
}

/** The parsed manifest object, or a CheckError. */
export function readPluginManifest(buffer, limits = JAR_LIMITS) {
  const { entries, offset } = readCentralDirectory(buffer, limits);
  let expected = 0;
  let manifest;
  for (const entry of [...entries].sort((a, b) => a.offset - b.offset)) {
    if (entry.offset !== expected) throw broken('gap or overlap between entries');
    const { start, next } = readLocal(buffer, entry, offset);
    if (entry.name === MANIFEST && entry.size > limits.maxManifestSize) throw overLimit('kuml-plugin.json is too large');
    const data = content(buffer, entry, start);
    if (entry.name === MANIFEST) manifest = data;
    expected = next;
  }
  if (expected !== offset) throw broken('unlisted data before the central directory');
  if (manifest === undefined) {
    throw new CheckError('MANIFEST_MISSING', 'the JAR has no kuml-plugin.json at its root', MANIFEST_FIX);
  }
  return parseManifest(manifest);
}
