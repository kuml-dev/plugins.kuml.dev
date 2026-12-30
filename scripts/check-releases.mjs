#!/usr/bin/env node
/**
 * Verify every released artefact: download it, check size and SHA-256 and compare the
 * kuml-plugin.json inside the JAR with the registry. The artefact is never written to
 * disk, executed or loaded.
 *
 * Usage: node scripts/check-releases.mjs
 */
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CheckError } from './lib/check-error.mjs';
import { JAR_LIMITS, readPluginManifest } from './lib/jar.mjs';
import { download } from './lib/net.mjs';
import { releaseRangeProblem } from './lib/range.mjs';
import {
  API_MISSING_FIX,
  HIGH_RISK_PERMISSIONS,
  RANGE_INCLUDES_FIX,
  RANGE_INVALID_FIX,
  USE_JAR_VALUE_FIX,
  compareVersions,
  createIndexValidator,
  loadSchema,
  releaseProblems,
} from './lib/releases.mjs';
import { sanitize } from './lib/sanitize.mjs';

export { sanitize };

const MAX_RELEASES_PER_RUN = 20;

const PUBLISH_FIX = 'upload the JAR under a permanent https URL and record its exact size and SHA-256 in the release.';
const MANIFEST_FIX = 'correct the kuml-plugin.json inside the JAR, rebuild it and publish it under a new version.';

const schema = loadSchema('kuml-plugin.schema.json');
const PERMISSIONS = new Set(schema.properties.permissions.items.enum);
const CATEGORIES = new Set(schema.properties.extensions.items.properties.category.enum);

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value !== '';

/** The fields the client relies on; the full repository schema would reject valid JARs. */
function manifestShapeProblem(manifest) {
  const nulls = Object.entries(manifest).filter(([, value]) => value === null).map(([key]) => key);
  if (nulls.length > 0) return `has null in "${sanitize(nulls[0], 40)}"`;
  if (manifest.schemaVersion !== 1) return 'needs "schemaVersion": 1';
  for (const field of ['id', 'name', 'version']) {
    if (!isText(manifest[field])) return `needs a non-empty string "${field}"`;
  }
  for (const field of ['pluginApiVersion', 'kumlVersionRange']) {
    if (manifest[field] !== undefined && typeof manifest[field] !== 'string') return `needs "${field}" to be a string`;
  }
  if (!Array.isArray(manifest.permissions) || !manifest.permissions.every((p) => PERMISSIONS.has(p))) {
    return 'needs "permissions" to be an array of known permissions';
  }
  const extension = (e) => isObject(e) && CATEGORIES.has(e.category) && isText(e.implementation) && isText(e.id);
  if (!Array.isArray(manifest.extensions) || manifest.extensions.length === 0 || !manifest.extensions.every(extension)) {
    return 'needs a non-empty "extensions" array with category, implementation and id';
  }
  return null;
}

const permissionSet = (list) => JSON.stringify([...new Set(list)].sort());
const extensionList = (list) =>
  JSON.stringify((Array.isArray(list) ? list : []).map((e) => [e?.category, e?.implementation, e?.id]));
const shown = (value) => (value === undefined ? '(missing)' : `"${sanitize(value)}"`);

/** Differences between the manifest in the JAR and the registry, as CheckErrors. */
function compareManifest(jar, entry, release, repository) {
  const problems = [];
  const mismatch = (code, field, actual, expected, fix = USE_JAR_VALUE_FIX) =>
    problems.push(new CheckError(code, `"${field}" in the JAR is ${actual}, the registry says ${expected}.`, fix));

  if (jar.id !== entry.id) mismatch('MISMATCH_ID', 'id', shown(jar.id), shown(entry.id));
  if (jar.version !== release.version) mismatch('MISMATCH_VERSION', 'version', shown(jar.version), shown(release.version));
  if (jar.pluginApiVersion === undefined) {
    problems.push(new CheckError('API_MISSING', 'the kuml-plugin.json inside the JAR does not declare pluginApiVersion.', API_MISSING_FIX));
  } else if (jar.pluginApiVersion !== release.pluginApiVersion) {
    mismatch('MISMATCH_API', 'pluginApiVersion', shown(jar.pluginApiVersion), shown(release.pluginApiVersion));
  }
  if (jar.kumlVersionRange !== undefined) {
    const range = releaseRangeProblem(jar.kumlVersionRange);
    if (range) {
      problems.push(new CheckError(
        'RANGE_UNSUPPORTED',
        `kumlVersionRange ${shown(jar.kumlVersionRange)} in the JAR is not allowed: ${range.reason}.`,
        range.kind === 'invalid' ? RANGE_INVALID_FIX : RANGE_INCLUDES_FIX,
      ));
    }
  }
  if (jar.kumlVersionRange !== release.kumlVersionRange) {
    mismatch('MISMATCH_RANGE', 'kumlVersionRange', shown(jar.kumlVersionRange), shown(release.kumlVersionRange));
  }
  if (permissionSet(jar.permissions) !== permissionSet(release.permissions)) {
    mismatch('MISMATCH_PERMISSIONS', 'permissions', sanitize(permissionSet(jar.permissions)), sanitize(permissionSet(release.permissions)));
  }
  // The repository manifest describes the newest release: that is what the website shows.
  if (repository !== undefined) {
    const fix = `make it match between public/plugins/${sanitize(entry.id)}/kuml-plugin.json and the JAR of the newest release.`;
    if (jar.name !== repository.name) mismatch('MISMATCH_NAME', 'name', shown(jar.name), shown(repository.name), fix);
    if (extensionList(jar.extensions) !== extensionList(repository.extensions)) {
      mismatch('MISMATCH_EXTENSIONS', 'extensions', sanitize(extensionList(jar.extensions)), sanitize(extensionList(repository.extensions)), fix);
    }
  }
  return problems;
}

const failure = (who, error) =>
  `❌ ${who} [${error.code}] ${error.message}${error.fix ? `\n   Fix: ${error.fix}` : ''}`;

export async function checkReleases({ cwd, lookup, request, timeoutMs = 30_000, limits = JAR_LIMITS }) {
  const messages = [];
  const error = (text) => messages.push({ level: 'error', text });
  const info = (text) => messages.push({ level: 'info', text });
  const result = () => ({ ok: !messages.some((m) => m.level === 'error'), messages });
  const pluginsDir = resolve(cwd, 'public/plugins');

  let index;
  try {
    index = JSON.parse(readFileSync(join(pluginsDir, 'index.json'), 'utf-8'));
  } catch (e) {
    error(`❌ cannot read/parse public/plugins/index.json: ${sanitize(e.message)}`);
    return result();
  }
  for (const violation of createIndexValidator()(index, 'public/plugins/index.json')) error(`❌ ${violation}`);
  if (messages.length > 0) return result();

  const listed = index.plugins.filter((entry) => entry.releases !== undefined);
  for (const entry of listed) {
    for (const problem of releaseProblems(entry)) {
      error(failure(`${sanitize(entry.id)} ${sanitize(problem.version)}`, problem));
    }
  }
  if (messages.length > 0) return result();

  const jobs = listed.flatMap((entry) =>
    [...entry.releases]
      .sort((a, b) => compareVersions(b.version, a.version))
      .map((release, i) => ({ entry, release, newest: i === 0 })),
  );
  if (jobs.length === 0) {
    info('✅ no releases to verify');
    return result();
  }
  if (jobs.length > MAX_RELEASES_PER_RUN) {
    error(`❌ ${jobs.length} releases, at most ${MAX_RELEASES_PER_RUN} are verified per run: switch to changed-only verification`);
    return result();
  }

  for (const { entry, release, newest } of jobs) {
    const who = `${sanitize(entry.id)} ${sanitize(release.version)}`;
    try {
      const { body, finalHost } = await download(release.url, { maxBytes: release.size, timeoutMs, lookup, request });
      if (body.length !== release.size) {
        throw new CheckError('SIZE_MISMATCH', `artefact has ${body.length} bytes, the registry says ${release.size}.`, PUBLISH_FIX);
      }
      const sha256 = createHash('sha256').update(body).digest('hex');
      if (sha256 !== release.sha256) {
        throw new CheckError(
          'HASH_MISMATCH',
          `artefact sha256 is ${sha256}, the registry says ${release.sha256}.`,
          'a published JAR must not change; publish a new version.',
        );
      }
      const manifest = readPluginManifest(body, limits);
      const shape = manifestShapeProblem(manifest);
      if (shape) throw new CheckError('MANIFEST_INVALID', `kuml-plugin.json inside the JAR ${shape}.`, MANIFEST_FIX);

      // entry.id matched the schema pattern above, so it is safe as a path segment.
      const repository = newest
        ? JSON.parse(readFileSync(join(pluginsDir, entry.id, 'kuml-plugin.json'), 'utf-8'))
        : undefined;
      const problems = compareManifest(manifest, entry, release, repository);
      for (const problem of problems) error(failure(who, problem));
      if (problems.length === 0) {
        const permissions = release.permissions
          .map((p) => (HIGH_RISK_PERMISSIONS.has(p) ? `${p} (HIGH-RISK)` : p))
          .join(', ');
        info(
          `✅ ${who} (plugin API ${sanitize(release.pluginApiVersion)}, ${body.length} bytes)\n` +
            `   url:         ${sanitize(release.url, 2048)}\n` +
            `   served by:   ${sanitize(finalHost)}\n` +
            `   sha256:      ${sha256}\n` +
            `   permissions: ${permissions || '(none)'}`,
        );
      }
    } catch (e) {
      // Fail closed: anything unexpected counts as a failed release, the others are still checked.
      error(failure(who, e instanceof CheckError ? e : { code: 'INTERNAL', message: sanitize(e?.message ?? e) }));
    }
  }
  return result();
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  if (process.argv.length > 2) {
    console.error('Usage: node scripts/check-releases.mjs');
    process.exit(1);
  }
  const { ok, messages } = await checkReleases({ cwd: process.cwd() });
  for (const { level, text } of messages) (level === 'error' ? console.error : console.log)(text);
  process.exitCode = ok ? 0 : 1;
}
