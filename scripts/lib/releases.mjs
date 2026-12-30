/** Rules for the "releases" of an index entry, shared by build-index and check-releases. */
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { releaseRangeProblem } from './range.mjs';
import { sanitize } from './sanitize.mjs';

export const HIGH_RISK_PERMISSIONS = new Set(['fs.write', 'network.http', 'process.exec']);

export const API_MISSING_FIX =
  'build the plugin against the plugin API of a kUML version after 0.60.0, add "pluginApiVersion": "1.0" to its ' +
  'kuml-plugin.json, rebuild the JAR and publish it under a new version. Adding the field only in this registry does not help.';

const UNTESTABLE =
  ' kUML master still reports 0.60.0, so a JAR with such a range cannot be tested before the next kUML release.';

export const RANGE_INCLUDES_FIX =
  'drop kumlVersionRange from the kuml-plugin.json inside the JAR (it is optional), or use a range that starts after ' +
  '0.60.0, e.g. ">=0.61.0"; rebuild the JAR and publish it under a new version.' + UNTESTABLE;

export const RANGE_INVALID_FIX =
  'drop kumlVersionRange from the kuml-plugin.json inside the JAR (it is optional), or use e.g. ">=0.61.0, <1.0.0" or ' +
  '"[0.61.0,1.0.0)"; rebuild the JAR and publish it under a new version.' + UNTESTABLE;

export const USE_JAR_VALUE_FIX = 'use the value from the kuml-plugin.json inside the JAR in both files.';

export function loadSchema(name) {
  return JSON.parse(readFileSync(new URL(`../../schema/v1/${name}`, import.meta.url), 'utf-8'));
}

/** Returns (index, label) => string[] of schema violations. */
export function createIndexValidator() {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  ajv.addSchema(loadSchema('kuml-plugin.schema.json'));
  const validate = ajv.compile(loadSchema('registry-index.schema.json'));
  return (index, label) => {
    if (validate(index)) return [];
    return (validate.errors ?? []).map((err) => {
      const position = /^\/plugins\/(\d+)/.exec(err.instancePath)?.[1];
      const id = position === undefined ? undefined : index.plugins[Number(position)]?.id;
      const extra = err.params?.additionalProperty ? ` "${sanitize(err.params.additionalProperty)}"` : '';
      return `${label}: ${sanitize(err.instancePath) || '(root)'}${id ? ` (${sanitize(id)})` : ''} ${sanitize(err.message, 300)}${extra}`;
    });
  };
}

/** Compares two plain X.Y.Z versions. */
export function compareVersions(a, b) {
  const x = a.split('.').map(BigInt);
  const y = b.split('.').map(BigInt);
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  }
  return 0;
}

/** null if the release URL is acceptable, otherwise the reason. */
export function artifactUrlProblem(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return 'it is not an absolute URL';
  }
  if (parsed.protocol !== 'https:') return 'it is not an https URL';
  if (parsed.href !== url) return 'it is not written in its normalised form';
  if (parsed.username || parsed.password) return 'it contains user information';
  if (parsed.port) return 'it names a port';
  if (url.includes('?') || url.includes('#')) return 'it has a query or a fragment';
  if (parsed.hostname.startsWith('[') || isIP(parsed.hostname)) return 'the host is an IP address';
  if (parsed.hostname.endsWith('.')) return 'the host ends with a dot';
  const file = parsed.pathname.slice(parsed.pathname.lastIndexOf('/') + 1);
  if (!file.endsWith('.jar')) return 'the file name does not end in .jar';
  if (file.length > 128) return 'the file name is longer than 128 characters';
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(file)) return 'the file name is a Windows device name';
  return null;
}

/** Problems of the releases themselves: duplicates, URL, kUML range, missing plugin API version. */
export function releaseProblems(entry) {
  const problems = [];
  const seen = new Set();
  for (const release of entry.releases) {
    const { version } = release;
    const at = `release ${sanitize(version)}`;
    if (seen.has(version)) {
      problems.push({ version, code: 'DUPLICATE_VERSION', message: `${at} is listed twice`, fix: 'keep one entry per version; a published release never changes.' });
    }
    seen.add(version);
    const urlProblem = artifactUrlProblem(release.url);
    if (urlProblem) {
      problems.push({ version, code: 'URL_INVALID', message: `${at}: "url" is not allowed: ${urlProblem}`, fix: 'publish the JAR under a permanent https URL with a plain file name ending in .jar.' });
    }
    if (release.pluginApiVersion === undefined) {
      problems.push({ version, code: 'API_MISSING', message: `${at} has no pluginApiVersion`, fix: API_MISSING_FIX });
    }
    if (release.kumlVersionRange !== undefined) {
      const range = releaseRangeProblem(release.kumlVersionRange);
      if (range) {
        problems.push({
          version,
          code: 'RANGE_UNSUPPORTED',
          message: `${at}: kumlVersionRange "${sanitize(release.kumlVersionRange)}" is not allowed: ${range.reason}`,
          fix: range.kind === 'invalid' ? RANGE_INVALID_FIX : RANGE_INCLUDES_FIX,
        });
      }
    }
  }
  return problems;
}

const shown = (value) => (value === undefined ? '(missing)' : `"${sanitize(value)}"`);
const sortedPermissions = (value) => (Array.isArray(value) ? [...value].map(String).sort() : undefined);

/** The manifest in the repository describes the newest release; one problem per differing field. */
export function newestReleaseMismatches(id, manifest, release) {
  const problems = [];
  const differs = (field, mine, theirs, fix) =>
    problems.push({
      message: `"${field}" differs: kuml-plugin.json has ${mine}, the newest release in index.json has ${theirs}`,
      fix,
    });

  if (manifest.version !== release.version) {
    const [core, ...suffix] = String(manifest.version).split('-');
    let fix;
    if (suffix.length > 0) {
      fix = `pre-releases can be listed but not published as a release; set "version" to "${sanitize(release.version)}".`;
    } else if (/^\d+\.\d+\.\d+$/.test(core) && compareVersions(core, release.version) > 0) {
      fix = `add release ${sanitize(manifest.version)} to "releases" in index.json, or set "version" back to "${sanitize(release.version)}".`;
    } else {
      fix = `set "version" in kuml-plugin.json to "${sanitize(release.version)}".`;
    }
    differs('version', shown(manifest.version), shown(release.version), fix);
  }
  // A release without pluginApiVersion is reported by releaseProblems.
  if (release.pluginApiVersion !== undefined && manifest.pluginApiVersion !== release.pluginApiVersion) {
    differs('pluginApiVersion', shown(manifest.pluginApiVersion), shown(release.pluginApiVersion), USE_JAR_VALUE_FIX);
  }
  if (manifest.kumlVersionRange !== release.kumlVersionRange) {
    differs('kumlVersionRange', shown(manifest.kumlVersionRange), shown(release.kumlVersionRange), USE_JAR_VALUE_FIX);
  }
  const mine = sortedPermissions(manifest.permissions);
  const theirs = sortedPermissions(release.permissions);
  if (JSON.stringify(mine) !== JSON.stringify(theirs)) {
    const list = (value) => (value === undefined ? '(missing)' : `[${sanitize(value.join(', '))}]`);
    differs('permissions', list(mine), list(theirs), USE_JAR_VALUE_FIX);
  }
  return problems;
}
