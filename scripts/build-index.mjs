#!/usr/bin/env node
/**
 * Regenerate public/plugins/index.json from all public/plugins/<id>/kuml-plugin.json files.
 *
 * Manifest fields come from the manifests only. The registry-only fields below exist
 * solely in the index and are carried over from the current index.json. "downloads" and
 * "sha256" are derived from the newest entry of "releases". Any error
 * (unreadable index or manifest, schema violation) leaves index.json untouched.
 *
 * Usage: node scripts/build-index.mjs [--check]
 *   --check   never write; fail if index.json is invalid or out of sync with the manifests
 *
 * Data is read relative to the working directory, the schemas relative to this script.
 */
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { compareVersions, createIndexValidator, newestReleaseMismatches, releaseProblems } from './lib/releases.mjs';

const REGISTRY_ONLY_FIELDS = [
  'signingKeys',
  'signaturePublicKey',
  'releases',
  'downloadCount',
  'rating',
  'ratingCount',
  'reviews',
  'screenshotUrls',
];
const BASE_URL = 'https://plugins.kuml.dev';

const args = process.argv.slice(2);
if (args.some((a) => a !== '--check')) {
  console.error('Usage: node scripts/build-index.mjs [--check]');
  process.exit(1);
}
const check = args.includes('--check');

const pluginsDir = resolve(process.cwd(), 'public/plugins');
const indexPath = join(pluginsDir, 'index.json');

let errorCount = 0;
function fail(message) {
  console.error(`❌ ${message}`);
  errorCount++;
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const indexViolations = createIndexValidator();

function validateAgainstSchema(index, label) {
  for (const message of indexViolations(index, label)) fail(message);
}

/** Current index as { text, index, entries }. Anything unreadable is an error, never an empty index. */
function readExistingEntries(path) {
  const result = { text: undefined, index: undefined, entries: new Map() };
  try {
    result.text = readFileSync(path, 'utf-8');
  } catch (e) {
    if (e.code !== 'ENOENT') fail(`Cannot read ${path}: ${e.message}`);
    else if (check) fail(`${path} does not exist`);
    return result;
  }
  try {
    result.index = JSON.parse(result.text);
  } catch (e) {
    fail(`Cannot parse ${path}: ${e.message}`);
    return result;
  }
  if (!isObject(result.index) || !Array.isArray(result.index.plugins)) {
    fail(`${path}: "plugins" is not an array`);
    return result;
  }
  for (const entry of result.index.plugins) {
    if (!isObject(entry) || typeof entry.id !== 'string') {
      fail(`${path}: every entry must be an object with a string "id"`);
    } else if (result.entries.has(entry.id)) {
      fail(`${path}: duplicate plugin ID "${entry.id}"`);
    } else {
      result.entries.set(entry.id, entry);
    }
  }
  return result;
}

/** Recursively drop null-valued object properties (array elements are left for the schema to reject). */
function stripNulls(value) {
  if (Array.isArray(value)) return value.map(stripNulls);
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== null)
      .map(([k, v]) => [k, stripNulls(v)]),
  );
}

/** Only releases of this shape can be sorted and derived from; anything else is left for the schema. */
function areUsableReleases(releases) {
  return (
    Array.isArray(releases) &&
    releases.length > 0 &&
    releases.every((r) => isObject(r) && typeof r.version === 'string' && /^\d+\.\d+\.\d+$/.test(r.version))
  );
}

function buildEntry(dirName, manifest, existing) {
  const registryOnly = {};
  for (const field of REGISTRY_ONLY_FIELDS) {
    const value = existing?.[field];
    if (value !== undefined && value !== null) registryOnly[field] = stripNulls(value);
  }

  // The client downloads the artefact from "downloads"; both values are derived, never taken over.
  const defaultDownloads = `plugins/${dirName}/releases/`;
  let downloads = defaultDownloads;
  let sha256;
  let newest;
  if (areUsableReleases(registryOnly.releases)) {
    registryOnly.releases = [...registryOnly.releases].sort((a, b) => compareVersions(b.version, a.version));
    newest = registryOnly.releases[0];
    downloads = newest.url;
    sha256 = newest.sha256;
  } else if (
    registryOnly.releases === undefined &&
    existing !== undefined &&
    (existing.sha256 !== undefined || (existing.downloads !== undefined && existing.downloads !== defaultDownloads))
  ) {
    console.warn(`⚠️  ${dirName}: hand-set downloads/sha256 dropped; add the artefact to "releases"`);
  }

  // JSON.stringify omits undefined values, e.g. a manifest without homepage or kumlVersionRange.
  const entry = {
    id: manifest.id,
    category: manifest.extensions?.[0]?.category,
    name: manifest.name,
    version: manifest.version,
    kumlVersionRange: manifest.kumlVersionRange,
    manifest: `plugins/${dirName}/kuml-plugin.json`,
    downloads,
    sha256,
    ...registryOnly,
    licenseSpdx: manifest.licenseSpdx,
    maintainer: manifest.maintainer,
    homepage: manifest.homepage,
  };

  if (newest !== undefined) {
    for (const { message, fix } of [...releaseProblems(entry), ...newestReleaseMismatches(dirName, manifest, newest)]) {
      fail(`${dirName}: ${message}\n   Fix: ${fix}`);
    }
  }
  return entry;
}

function buildIndex() {
  const existing = readExistingEntries(indexPath);
  const plugins = [];
  const seen = new Set();

  for (const dirName of readdirSync(pluginsDir).sort()) {
    const dir = join(pluginsDir, dirName);
    if (!statSync(dir).isDirectory()) continue;
    seen.add(dirName);

    let manifest;
    try {
      manifest = JSON.parse(readFileSync(join(dir, 'kuml-plugin.json'), 'utf-8'));
    } catch (e) {
      fail(`${dirName}: cannot read/parse kuml-plugin.json: ${e.message}`);
      continue;
    }
    if (!isObject(manifest)) {
      fail(`${dirName}: kuml-plugin.json is not a JSON object`);
      continue;
    }
    // Registry-only fields (signing keys!) are inherited by ID, so the ID must be bound to the directory.
    if (manifest.id !== dirName) {
      fail(`${dirName}: manifest id ${JSON.stringify(manifest.id)} does not match the directory name`);
      continue;
    }
    plugins.push(buildEntry(dirName, manifest, existing.entries.get(dirName)));
  }

  for (const id of existing.entries.keys()) {
    if (!seen.has(id)) console.warn(`ℹ️  ${id}: no manifest any more; its entry (including any signing keys) is dropped`);
  }

  const text = JSON.stringify({ schemaVersion: 1, baseUrl: BASE_URL, plugins }, null, 2) + '\n';
  return { text, existing };
}

const { text, existing } = buildIndex();
const built = JSON.parse(text);
// Validate the committed file first, so that e.g. a null there is reported by name.
if (check && existing.index !== undefined && Array.isArray(existing.index?.plugins)) {
  validateAgainstSchema(existing.index, 'public/plugins/index.json');
}
if (errorCount === 0 || check) validateAgainstSchema(built, 'generated index');

if (check) {
  if (existing.text !== undefined && existing.text.replace(/\r\n/g, '\n') !== text) {
    const after = new Map(built.plugins.map((p) => [p.id, JSON.stringify(p)]));
    const ids = [...new Set([...existing.entries.keys(), ...after.keys()])].filter(
      (id) => JSON.stringify(existing.entries.get(id)) !== after.get(id),
    );
    fail(`index.json is out of sync (${ids.length > 0 ? ids.join(', ') : 'order, top-level fields or formatting'})`);
    console.error('Run "npm run build-index" and commit public/plugins/index.json');
  }
  if (errorCount > 0) process.exit(1);
  console.log(`✅ index.json is in sync — ${built.plugins.length} plugin(s)`);
} else {
  if (errorCount > 0) {
    console.error(`\n❌ ${errorCount} error(s); index.json was not written`);
    process.exit(1);
  }
  writeFileSync(indexPath, text);
  for (const p of built.plugins) console.log(`✅ ${p.id} (${p.category}) v${p.version}`);
  console.log(`\n✅ index.json rebuilt — ${built.plugins.length} plugin(s)`);
}
