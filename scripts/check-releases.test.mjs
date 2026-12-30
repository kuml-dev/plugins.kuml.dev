// Tests for the artefact check. No network: lookup and request are injected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkReleases, sanitize } from './check-releases.mjs';
import { JAR_LIMITS, readPluginManifest } from './lib/jar.mjs';
import { download, isPublicAddress } from './lib/net.mjs';
import { zip } from './test-zip.mjs';

const MANIFEST = JSON.stringify({ id: 'x' });
const manifestEntry = (overrides = {}) => ({ name: 'kuml-plugin.json', data: MANIFEST, method: 8, ...overrides });
const other = (overrides = {}) => ({ name: 'a/B.class', data: 'class bytes '.repeat(10), method: 8, ...overrides });
const code = (expected) => (error) => {
  assert.equal(error.name, 'CheckError', error.stack);
  assert.equal(error.code, expected, error.message);
  return true;
};

const good = {
  stored: [manifestEntry({ method: 0 })],
  deflate: [other(), manifestEntry()],
  'deflate with data descriptor': [other({ descriptor: true }), manifestEntry({ descriptor: true })],
  'directory entries and empty files': [
    { name: 'META-INF/', data: '' },
    { name: 'empty', data: '', method: 8 },
    manifestEntry(),
  ],
  'UTF-8 flag and extra field': [manifestEntry({ flags: 0x800, extra: Buffer.from([0xfe, 0xca, 0, 0]) })],
};
for (const [name, entries] of Object.entries(good)) {
  test(`jar accepted: ${name}`, () => assert.deepEqual(readPluginManifest(zip(entries)), { id: 'x' }));
}

const valid = [other(), manifestEntry()];
const bad = {
  'not a zip': Buffer.from('plain text, long enough to be looked at as a zip'),
  'too short': Buffer.from('PK\x03\x04'),
  prefix: zip(valid, { prefix: Buffer.from('#!/bin/sh\n') }),
  suffix: zip(valid, { suffix: Buffer.from('x') }),
  comment: zip(valid, { end: { commentLength: 1 } }),
  'second disk': zip(valid, { end: { disk: 1 } }),
  'ZIP64 entry count': zip(valid, { end: { count: 0xffff } }),
  'ZIP64 offset': zip(valid, { end: { offset: 0xffffffff } }),
  'ZIP64 extra field': zip([manifestEntry({ extra: Buffer.from([1, 0, 0, 0]) })]),
  'malformed extra field': zip([manifestEntry({ extra: Buffer.from([1, 2, 9, 0]) })]),
  'count too low': zip(valid, { end: { count: 1 } }),
  'count too high': zip(valid, { end: { count: 3 } }),
  'central directory size wrong': zip(valid, { end: { size: 1 } }),
  'hidden local entry': zip([manifestEntry(), other({ name: 'hidden', hidden: true })]),
  'hidden local entry first': zip([other({ name: 'hidden', hidden: true }), manifestEntry()]),
  'two entries at one offset': zip([other({ name: 'aaaa' }), manifestEntry({ central: { offset: 0 } })]),
  'local name differs': zip([manifestEntry({ local: { name: Buffer.from('kuml-plugin.jsoN') } })]),
  'local method differs': zip([manifestEntry({ local: { method: 0 } })]),
  'local flags differ': zip([manifestEntry({ local: { flags: 0x800 } })]),
  'local CRC differs': zip([manifestEntry({ local: { crc: 1 } })]),
  'local size differs': zip([manifestEntry({ local: { usize: 1 } })]),
  'wrong CRC': zip([manifestEntry({ local: { crc: 1 }, central: { crc: 1 } })]),
  'encrypted': zip([manifestEntry({ flags: 0x1 })]),
  'unknown method': zip([manifestEntry({ method: 12 })]),
  'descriptor on stored entry': zip([manifestEntry({ method: 0, descriptor: true })]),
  'descriptor flag without descriptor': zip([manifestEntry({ flags: 0x8 })]),
  'deflate ends before csize': zip([
    manifestEntry({ raw: Buffer.concat([Buffer.from([0x01, 1, 0, 0xfe, 0xff, 0x41]), Buffer.from('junk')]), data: 'A' }),
  ]),
  'corrupt deflate stream': zip([manifestEntry({ raw: Buffer.from([0xff, 0xff, 0xff]) })]),
  'declared size too small (bomb)': zip([
    other({ data: 'a'.repeat(100000), local: { usize: 10 }, central: { usize: 10 } }),
    manifestEntry(),
  ]),
  'declared size zero': zip([other({ local: { usize: 0 }, central: { usize: 0 } }), manifestEntry()]),
  'stored size differs': zip([manifestEntry({ method: 0, local: { usize: 3 }, central: { usize: 3 } })]),
  'duplicate name': zip([other(), other(), manifestEntry()]),
  'name is not UTF-8': (() => {
    const buffer = zip([other({ name: 'ab' }), manifestEntry()]);
    for (let at = buffer.indexOf('ab'); at >= 0; at = buffer.indexOf('ab', at + 1)) buffer[at] = 0xff;
    return buffer;
  })(),
};
for (const [name, buffer] of Object.entries(bad)) {
  test(`jar rejected: ${name}`, () => assert.throws(() => readPluginManifest(buffer), code('ZIP_INVALID')));
}

test('jar limits are enforced', () => {
  const limits = (overrides) => ({ ...JAR_LIMITS, ...overrides });
  assert.throws(() => readPluginManifest(zip(valid), limits({ maxEntries: 1 })), code('ZIP_LIMIT'));
  assert.throws(() => readPluginManifest(zip(valid), limits({ maxTotalSize: 50 })), code('ZIP_LIMIT'));
  assert.throws(() => readPluginManifest(zip(valid), limits({ maxManifestSize: 2 })), code('ZIP_LIMIT'));
});

test('jar manifest rules', () => {
  const reject = (entries, expected) => assert.throws(() => readPluginManifest(zip(entries)), code(expected));
  reject([other()], 'MANIFEST_MISSING');
  reject([{ name: 'sub/kuml-plugin.json', data: MANIFEST }], 'MANIFEST_MISSING');
  reject([{ name: '\ufeffkuml-plugin.json', data: MANIFEST }], 'MANIFEST_MISSING');
  reject([manifestEntry(), manifestEntry()], 'MANIFEST_DUPLICATE');
  reject([manifestEntry(), manifestEntry({ name: 'kuml-plugin.json/', data: '' })], 'MANIFEST_DUPLICATE');
  reject([manifestEntry(), manifestEntry({ name: 'META-INF/versions/21/kuml-plugin.json' })], 'MANIFEST_DUPLICATE');
  reject([manifestEntry(), manifestEntry({ name: 'meta-inf/VERSIONS/9/KUML-plugin.json' })], 'MANIFEST_DUPLICATE');
  reject([manifestEntry({ data: `\ufeff${MANIFEST}` })], 'MANIFEST_INVALID');
  reject([manifestEntry({ data: '{ nope' })], 'MANIFEST_INVALID');
  reject([manifestEntry({ data: '[]' })], 'MANIFEST_INVALID');
  reject([manifestEntry({ data: 'null' })], 'MANIFEST_INVALID');
  reject([manifestEntry({ data: Buffer.from([0x7b, 0xff, 0x7d]) })], 'MANIFEST_INVALID');
});

// --- network ---

const PUBLIC = '93.184.215.14';
const lookupTo = (...addresses) => async () => addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));

/**
 * A fake https.request. routes: href -> { status, headers, body, hang, truncated, error }.
 * Records every call with the address the pinned lookup handed out in both callback forms.
 */
function server(routes) {
  const calls = [];
  const request = (url, options, onResponse) => {
    const call = { href: url.href, options };
    options.lookup(url.hostname, { all: true }, (_, list) => (call.all = list));
    options.lookup(url.hostname, {}, (_, address, family) => (call.single = [address, family]));
    calls.push(call);
    const req = new EventEmitter();
    req.destroy = () => {};
    req.end = () => {
      const route = routes[url.href] ?? { status: 404 };
      if (route.silent) return;
      queueMicrotask(() => {
        if (route.error) return req.emit('error', Object.assign(new Error('boom ?token=secret'), { code: route.error }));
        const res = new EventEmitter();
        res.statusCode = route.status ?? 200;
        res.headers = route.headers ?? {};
        res.complete = false;
        res.destroy = () => (res.destroyed = true);
        call.response = res;
        onResponse(res);
        if (route.hang || res.destroyed) return;
        for (const chunk of [route.body ?? Buffer.alloc(0)].flat()) res.emit('data', chunk);
        if (!route.truncated) {
          res.complete = true;
          res.emit('end');
        }
        res.emit('close');
      });
    };
    return req;
  };
  return { request, calls };
}

const URL1 = 'https://example.com/dl/x-1.0.0.jar';
const get = (routes, options = {}) => {
  const fake = server(routes);
  return {
    calls: fake.calls,
    result: download(options.url ?? URL1, {
      maxBytes: 100,
      timeoutMs: 2000,
      lookup: lookupTo(PUBLIC),
      request: fake.request,
      ...options,
    }),
  };
};
const redirect = (location, status = 302) => ({ status, headers: { location } });

test('public and non-public addresses', () => {
  for (const address of [PUBLIC, '8.8.8.8', '2606:4700::1111']) assert.equal(isPublicAddress(address), true, address);
  for (const address of [
    '0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '192.0.0.1', '192.0.2.1',
    '192.88.99.1', '192.168.1.1', '198.18.0.1', '198.51.100.1', '203.0.113.1', '224.0.0.1', '240.0.0.1',
    '255.255.255.255', '168.63.129.16', '::', '::1', '::ffff:127.0.0.1', '::ffff:8.8.8.8', '64:ff9b::7f00:1',
    'fc00::1', 'fd00::1', 'fe80::1', 'ff02::1', '2001::1', '2001:db8::1', '2002:7f00:1::', '3fff::1',
    'fe80::1%en0', '2606:4700::1111%1', 'localhost', '', undefined, '127.1',
  ]) {
    assert.equal(isPublicAddress(address), false, String(address));
  }
});

test('a download is pinned to the checked address and verifies TLS against the host', async () => {
  const { result, calls } = get({ [URL1]: { body: Buffer.from('jar') } });
  const { body, finalHost } = await result;
  assert.equal(body.toString(), 'jar');
  assert.equal(finalHost, 'example.com');
  assert.deepEqual(calls[0].all, [{ address: PUBLIC, family: 4 }]);
  assert.deepEqual(calls[0].single, [PUBLIC, 4]);
  assert.equal(calls[0].options.servername, 'example.com');
  assert.equal(calls[0].options.rejectUnauthorized, true);
  assert.equal(calls[0].options.agent, false);
  assert.equal(calls[0].options.headers['accept-encoding'], 'identity');
  assert.equal(calls[0].response.destroyed, true);
});

test('IPv4 is preferred in a mixed answer', async () => {
  const { result, calls } = get({ [URL1]: { body: Buffer.from('a') } }, { lookup: lookupTo('2606:4700::1111', PUBLIC) });
  await result;
  assert.deepEqual(calls[0].single, [PUBLIC, 4]);
});

for (const url of [
  'http://example.com/x.jar',
  'https://example.com:8443/x.jar',
  'https://user@example.com/x.jar',
  'https://127.0.0.1/x.jar',
  'https://[::1]/x.jar',
  'https://2130706433/x.jar',
  'https://example.com./x.jar',
  'file:///etc/passwd',
  'nonsense',
]) {
  test(`download refuses ${url}`, async () => {
    const { result, calls } = get({}, { url });
    await assert.rejects(result, code('URL_INVALID'));
    assert.equal(calls.length, 0);
  });
}

test('a DNS answer with one private address is refused', async () => {
  for (const addresses of [['127.0.0.1'], [PUBLIC, '10.0.0.1'], ['::1'], [PUBLIC, 'fe80::1']]) {
    const { result, calls } = get({}, { lookup: lookupTo(...addresses) });
    await assert.rejects(result, code('ADDRESS_FORBIDDEN'));
    assert.equal(calls.length, 0);
  }
});

test('redirect targets are checked like the first url', async () => {
  const lookup = async (host) => [{ address: host === 'internal.example' ? '192.168.0.1' : PUBLIC, family: 4 }];
  await assert.rejects(get({ [URL1]: redirect('https://internal.example/x?sig=1') }, { lookup }).result, code('ADDRESS_FORBIDDEN'));
  await assert.rejects(get({ [URL1]: redirect('http://example.com/x') }).result, code('URL_INVALID'));
  await assert.rejects(get({ [URL1]: redirect('https://169.254.169.254/latest') }).result, code('URL_INVALID'));
  await assert.rejects(get({ [URL1]: redirect('https://[bad') }).result, code('URL_INVALID'));
});

test('five redirects are followed, a sixth is not, and a query is allowed', async () => {
  const chain = (hops) => {
    const routes = {};
    let url = URL1;
    for (let i = 0; i < hops; i++) {
      const next = `https://cdn.example/h${i}?token=abc`;
      routes[url] = redirect(next, [301, 302, 303, 307, 308][i % 5]);
      url = next;
    }
    routes[url] = { body: Buffer.from('ok') };
    return routes;
  };
  const five = get(chain(5));
  assert.equal((await five.result).finalHost, 'cdn.example');
  assert.equal(five.calls.length, 6);
  await assert.rejects(get(chain(6)).result, code('TOO_MANY_REDIRECTS'));
});

test('oversized bodies are cut off with and without a truthful content-length', async () => {
  const big = Buffer.alloc(60);
  for (const headers of [{}, { 'content-length': '5' }, { 'content-length': '1000' }]) {
    await assert.rejects(get({ [URL1]: { headers, body: [big, big] } }).result, code('TOO_LARGE'));
  }
});

test('status, encoding, network and truncation errors', async () => {
  await assert.rejects(get({}).result, code('HTTP_STATUS'));
  await assert.rejects(get({ [URL1]: { status: 206 } }).result, code('HTTP_STATUS'));
  await assert.rejects(get({ [URL1]: { status: 302 } }).result, code('HTTP_STATUS'));
  await assert.rejects(get({ [URL1]: { headers: { 'content-encoding': 'gzip' } } }).result, code('NETWORK'));
  await assert.rejects(get({ [URL1]: { body: Buffer.from('a'), truncated: true } }).result, code('NETWORK'));
  await assert.rejects(get({ [URL1]: { error: 'ECONNRESET' } }).result, (e) => {
    assert.doesNotMatch(e.message, /secret/);
    return code('NETWORK')(e);
  });
});

test('hanging lookup, request and body end with TIMEOUT', async () => {
  const options = { timeoutMs: 30 };
  await assert.rejects(get({}, { ...options, lookup: () => new Promise(() => {}) }).result, code('TIMEOUT'));
  await assert.rejects(get({ [URL1]: { silent: true } }, options).result, code('TIMEOUT'));
  await assert.rejects(get({ [URL1]: { hang: true } }, options).result, code('TIMEOUT'));
});

// --- check-releases ---

const ID = 'com.example.plugin';
const EXTENSIONS = [{ category: 'theme', implementation: 'com.example.Plugin', id: 'fixture' }];
const jarManifest = (version, overrides = {}) => ({
  schemaVersion: 1,
  id: ID,
  name: 'Fixture Plugin',
  version,
  pluginApiVersion: '1.0',
  extensions: EXTENSIONS,
  permissions: ['fs.read', 'fs.write'],
  ...overrides,
});
const jarOf = (manifest) => zip([other(), manifestEntry({ data: JSON.stringify(manifest) })]);
const sha = (buffer) => createHash('sha256').update(buffer).digest('hex');
const releaseOf = (version, jar, overrides = {}) => ({
  version,
  pluginApiVersion: '1.0',
  url: `https://example.com/dl/x-${version}.jar`,
  sha256: sha(jar),
  size: jar.length,
  permissions: ['fs.write', 'fs.read'],
  ...overrides,
});

/** Builds a temp registry; artefacts: list of { version, manifest, jar, release, route }. */
async function run(t, artefacts, { repository = {}, options = {}, editIndex } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'kuml-releases-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'public/plugins', ID), { recursive: true });
  const routes = {};
  const releases = artefacts.map(({ version = '1.0.0', manifest, jar, release, route }) => {
    const bytes = jar ?? jarOf(manifest ?? jarManifest(version));
    const entry = releaseOf(version, bytes, release);
    routes[entry.url] = route ?? { body: bytes };
    return entry;
  });
  const newest = releases[0];
  const repo = { ...jarManifest(newest?.version ?? '1.0.0'), maintainer: 'tester', licenseSpdx: 'MIT', ...repository };
  writeFileSync(join(root, 'public/plugins', ID, 'kuml-plugin.json'), JSON.stringify(repo));
  const index = {
    schemaVersion: 1,
    baseUrl: 'https://plugins.kuml.dev',
    plugins: [
      {
        id: ID,
        category: 'theme',
        name: repo.name,
        version: repo.version,
        manifest: `plugins/${ID}/kuml-plugin.json`,
        downloads: newest?.url ?? `plugins/${ID}/releases/`,
        ...(newest ? { sha256: newest.sha256, releases } : {}),
        licenseSpdx: 'MIT',
        maintainer: 'tester',
      },
    ],
  };
  editIndex?.(index);
  writeFileSync(join(root, 'public/plugins/index.json'), JSON.stringify(index));
  const fake = server(routes);
  const result = await checkReleases({
    cwd: root,
    lookup: lookupTo(PUBLIC),
    request: fake.request,
    timeoutMs: 2000,
    ...options,
  });
  return { ...result, calls: fake.calls, output: result.messages.map((m) => m.text).join('\n'), root };
}

const expectFailure = (result, ...patterns) => {
  assert.equal(result.ok, false, result.output);
  for (const pattern of patterns) assert.match(result.output, pattern);
};

test('no releases: nothing to verify', async (t) => {
  const result = await run(t, []);
  assert.equal(result.ok, true, result.output);
  assert.match(result.output, /no releases to verify/);
  assert.equal(result.calls.length, 0);
});

test('a correct release passes and is described for the reviewer', async (t) => {
  const result = await run(t, [{}]);
  assert.equal(result.ok, true, result.output);
  assert.match(result.output, /✅ com\.example\.plugin 1\.0\.0 \(plugin API 1\.0, \d+ bytes\)/);
  assert.match(result.output, /served by: +example\.com/);
  assert.match(result.output, /sha256: +[0-9a-f]{64}/);
  assert.match(result.output, /fs\.write \(HIGH-RISK\)/);
});

test('a range in JAR and release that excludes 0.60.0 passes', async (t) => {
  const range = { kumlVersionRange: '>=0.61.0' };
  const result = await run(t, [{ manifest: jarManifest('1.0.0', range), release: range }]);
  assert.equal(result.ok, true, result.output);
});

const failures = {
  'wrong hash': [{ release: { sha256: '0'.repeat(64) } }, /\[HASH_MISMATCH\] artefact sha256 is [0-9a-f]{64}, the registry says 0{64}/],
  'wrong size': [{ release: { size: 100000 } }, /\[SIZE_MISMATCH\]/],
  'too large': [{ release: { size: 10 } }, /\[TOO_LARGE\]/],
  'broken zip': [{ jar: Buffer.from('not a zip at all, but long enough') }, /\[ZIP_INVALID\]/],
  'no manifest': [{ jar: zip([other()]) }, /\[MANIFEST_MISSING\]/],
  'id': [{ manifest: jarManifest('1.0.0', { id: 'com.example.other' }) }, /\[MISMATCH_ID\]/],
  'version': [{ manifest: jarManifest('2.0.0') }, /\[MISMATCH_VERSION\]/],
  'API missing': [{ manifest: jarManifest('1.0.0', { pluginApiVersion: undefined }) }, /\[API_MISSING\] the kuml-plugin\.json inside the JAR does not declare pluginApiVersion\.\n   Fix: .*does not help/],
  'API differs': [{ manifest: jarManifest('1.0.0', { pluginApiVersion: '2.0' }) }, /\[MISMATCH_API\]/],
  'range only in the JAR': [{ manifest: jarManifest('1.0.0', { kumlVersionRange: '>=0.61.0' }) }, /\[MISMATCH_RANGE\]/],
  'range in the JAR includes 0.60.0': [{ manifest: jarManifest('1.0.0', { kumlVersionRange: '>=0.12.0' }) }, /\[RANGE_UNSUPPORTED\]/],
  'permissions': [{ manifest: jarManifest('1.0.0', { permissions: ['fs.read'] }) }, /\[MISMATCH_PERMISSIONS\]/],
  'unknown permission': [{ manifest: jarManifest('1.0.0', { permissions: ['root'] }) }, /\[MANIFEST_INVALID\]/],
  'null field': [{ manifest: jarManifest('1.0.0', { pluginApiVersion: null }) }, /\[MANIFEST_INVALID\]/],
  'empty extensions': [{ manifest: jarManifest('1.0.0', { extensions: [] }) }, /\[MANIFEST_INVALID\]/],
  'schema version': [{ manifest: jarManifest('1.0.0', { schemaVersion: 2 }) }, /\[MANIFEST_INVALID\]/],
  'name': [{ manifest: jarManifest('1.0.0', { name: 'Other' }) }, /\[MISMATCH_NAME\]/],
  'extensions': [{ manifest: jarManifest('1.0.0', { extensions: [{ ...EXTENSIONS[0], id: 'other' }] }) }, /\[MISMATCH_EXTENSIONS\]/],
  'status': [{ route: { status: 500 } }, /\[HTTP_STATUS\]/],
};
for (const [name, [artefact, pattern]] of Object.entries(failures)) {
  test(`check-releases fails: ${name}`, async (t) => {
    expectFailure(await run(t, [artefact]), pattern);
  });
}

test('name and extensions of an older release are not compared', async (t) => {
  const result = await run(t, [{ version: '1.1.0' }, { version: '1.0.0', manifest: jarManifest('1.0.0', { name: 'Old name' }) }]);
  assert.equal(result.ok, true, result.output);
});

test('one failing release does not stop the next', async (t) => {
  const result = await run(t, [{ version: '1.1.0', route: { status: 404 } }, { version: '1.0.0' }]);
  expectFailure(result, /1\.1\.0 \[HTTP_STATUS\]/, /✅ com\.example\.plugin 1\.0\.0/);
});

test('an unexpected exception fails the release', async (t) => {
  const result = await run(t, [{}], {
    options: { request: () => { throw new Error('unexpected'); } },
  });
  expectFailure(result, /\[(INTERNAL|NETWORK)\]/);
});

test('more than 20 releases ask for changed-only verification', async (t) => {
  const artefacts = Array.from({ length: 21 }, (_, i) => ({ version: `1.${20 - i}.0` }));
  const result = await run(t, artefacts);
  expectFailure(result, /switch to changed-only verification/);
  assert.equal(result.calls.length, 0);
});

test('an invalid index or release is rejected before anything is downloaded', async (t) => {
  for (const release of [{ url: 'https://127.0.0.1/x.jar' }, { kumlVersionRange: '>=0.12.0' }, { size: 0 }, { url: 'http://example.com/x.jar' }]) {
    const result = await run(t, [{ release }]);
    expectFailure(result);
    assert.equal(result.calls.length, 0, result.output);
  }
  expectFailure(await run(t, [{}], { editIndex: (index) => (index.plugins = 'x') }), /plugins/);
});

test('foreign values cannot forge workflow commands', async (t) => {
  const evil = 'x\n::error::pwned ##[group] \u001b[31mred :::: ';
  const result = await run(t, [{ manifest: jarManifest('1.0.0', { id: evil, name: evil, pluginApiVersion: evil, kumlVersionRange: evil }) }]);
  expectFailure(result, /MISMATCH_ID/);
  assert.doesNotMatch(result.output, /::|##\[|\u001b/);
  for (const line of result.output.split('\n')) assert.match(line, /^(❌|✅|   )/);
  const extra = await run(t, [{}], { editIndex: (index) => (index.plugins[0][evil] = 1) });
  expectFailure(extra, /additional properties/);
  assert.doesNotMatch(extra.output, /::|##\[|\u001b|\n::/);
});

test('sanitize', () => {
  assert.equal(sanitize('a\r\nb\u001b'), 'a??b?');
  assert.doesNotMatch(sanitize(':::::##[##['), /::|##\[/);
  assert.equal(sanitize('x'.repeat(500)).length, 200);
});

test('the command takes no arguments', () => {
  const script = fileURLToPath(new URL('check-releases.mjs', import.meta.url));
  assert.equal(spawnSync(process.execPath, [script, '--skip'], { encoding: 'utf-8' }).status, 1);
});

// A temporary registry, not the committed one: once that lists releases, the command
// downloads them, which is the job of "npm run check-releases" and not of the tests.
test('the command passes on a registry without releases', (t) => {
  const script = fileURLToPath(new URL('check-releases.mjs', import.meta.url));
  const root = mkdtempSync(join(tmpdir(), 'kuml-releases-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'public/plugins'), { recursive: true });
  const index = { schemaVersion: 1, baseUrl: 'https://plugins.kuml.dev', plugins: [] };
  writeFileSync(join(root, 'public/plugins/index.json'), JSON.stringify(index));
  const result = spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf-8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /no releases to verify/);
});

test('the check scripts cannot execute artefact code', () => {
  const dir = fileURLToPath(new URL('.', import.meta.url));
  const files = ['check-releases.mjs', ...readdirSync(join(dir, 'lib')).map((f) => join('lib', f))];
  for (const file of files) {
    const source = readFileSync(join(dir, file), 'utf-8');
    assert.doesNotMatch(source, /child_process|node:vm|['"]vm['"]|\bimport\s*\(|\beval\s*\(|new Function|writeFile/, file);
  }
});
