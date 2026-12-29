// Tests for the registry scripts. Each test builds a throw-away registry in a temp
// directory and runs the real scripts with that directory as working directory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = (name) => fileURLToPath(new URL(name, import.meta.url));

const ALL_PERMISSIONS = ['render.read-resources', 'fs.read', 'fs.write', 'network.http', 'process.exec'];
const ID = 'dev.kuml.plugins.reverse-cpp';

function manifest(id = ID, overrides = {}) {
  return {
    schemaVersion: 1,
    id,
    name: 'Fixture Plugin',
    version: '1.0.0',
    kumlVersionRange: '>=0.13.0',
    extensions: [{ category: 'reverse', implementation: 'com.example.Plugin', id: 'fixture' }],
    permissions: ALL_PERMISSIONS,
    maintainer: 'tester',
    homepage: 'https://example.com',
    licenseSpdx: 'Apache-2.0',
    ...overrides,
  };
}

function fixture(t, manifests = { [ID]: manifest() }) {
  const root = mkdtempSync(join(tmpdir(), 'kuml-registry-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'public/plugins'), { recursive: true });
  const indexPath = join(root, 'public/plugins/index.json');
  const manifestPath = (dir) => join(root, 'public/plugins', dir, 'kuml-plugin.json');
  const run = (name, ...args) => {
    const r = spawnSync(process.execPath, [script(name), ...args], { cwd: root, encoding: 'utf-8' });
    return { status: r.status, output: r.stdout + r.stderr };
  };
  const reg = {
    indexPath,
    run,
    write(dir, content) {
      mkdirSync(join(root, 'public/plugins', dir), { recursive: true });
      writeFileSync(manifestPath(dir), typeof content === 'string' ? content : JSON.stringify(content, null, 2));
    },
    removeDir: (dir) => rmSync(join(root, 'public/plugins', dir), { recursive: true }),
    mkdir: (dir) => mkdirSync(join(root, 'public/plugins', dir), { recursive: true }),
    build: () => run('build-index.mjs'),
    check: () => run('build-index.mjs', '--check'),
    validate: (dir = ID) => run('validate-manifest.mjs', manifestPath(dir)),
    scan: () => run('scan-permissions.mjs'),
    unique: () => run('check-uniqueness.cjs'),
    text: () => readFileSync(indexPath, 'utf-8'),
    entries: () => JSON.parse(readFileSync(indexPath, 'utf-8')).plugins,
    editEntry(change) {
      const index = JSON.parse(readFileSync(indexPath, 'utf-8'));
      change(index.plugins[0], index);
      writeFileSync(indexPath, JSON.stringify(index, null, 2) + '\n');
    },
  };
  for (const [dir, content] of Object.entries(manifests)) reg.write(dir, content);
  return reg;
}

function built(t, manifests) {
  const reg = fixture(t, manifests);
  const result = reg.build();
  assert.equal(result.status, 0, result.output);
  return reg;
}

const expectStatus = (result, status) => assert.equal(result.status, status, result.output);

const REGISTRY_ONLY = {
  signingKeys: [
    { publicKey: 'QUJD', keyId: '2026', validFrom: '2026-01-01', validUntil: '2027-01-01', status: 'ACTIVE' },
    { publicKey: 'REVG', keyId: 'old', validFrom: '2025-01-01', status: 'REVOKED' },
  ],
  signaturePublicKey: 'QUJD',
  sha256: 'a'.repeat(64),
  downloadCount: 42,
  rating: 4.5,
  ratingCount: 2,
  reviews: [{ author: 'a', rating: 5, comment: 'good', date: '2026-06-23' }],
  screenshotUrls: ['screenshots/x/1.png'],
};

test('a good registry passes every script', (t) => {
  const reg = built(t);
  expectStatus(reg.validate(), 0);
  expectStatus(reg.scan(), 0);
  expectStatus(reg.unique(), 0);
  expectStatus(reg.check(), 0);
  assert.equal(reg.entries()[0].id, ID);
});

test('build, check, build is idempotent', (t) => {
  const reg = built(t);
  const first = reg.text();
  expectStatus(reg.check(), 0);
  expectStatus(reg.build(), 0);
  assert.equal(reg.text(), first);
});

test('--check accepts CRLF line endings and never writes', (t) => {
  const reg = built(t);
  const crlf = reg.text().replace(/\n/g, '\r\n');
  writeFileSync(reg.indexPath, crlf);
  expectStatus(reg.check(), 0);
  assert.equal(reg.text(), crlf);
});

test('registry-only fields survive a rebuild', (t) => {
  const reg = built(t);
  reg.editEntry((e) => Object.assign(e, REGISTRY_ONLY));
  expectStatus(reg.build(), 0);
  const entry = reg.entries()[0];
  for (const [field, value] of Object.entries(REGISTRY_ONLY)) assert.deepEqual(entry[field], value, field);
  expectStatus(reg.check(), 0);
});

test('a changed version with a kept sha256 warns', (t) => {
  const reg = built(t);
  reg.editEntry((e) => (e.sha256 = 'b'.repeat(64)));
  reg.write(ID, manifest(ID, { version: '1.1.0' }));
  const result = reg.build();
  expectStatus(result, 0);
  assert.match(result.output, /sha256 was kept/);
  assert.equal(reg.entries()[0].sha256, 'b'.repeat(64));
});

test('null values in the old index are reported by --check and removed by a rebuild', (t) => {
  const reg = built(t);
  reg.editEntry((e) => {
    e.signaturePublicKey = null;
    e.signingKeys = [{ publicKey: 'QUJD', keyId: 'k', validFrom: '2026-01-01', validUntil: null }];
  });
  const result = reg.check();
  expectStatus(result, 1);
  assert.match(result.output, /signaturePublicKey.*must be string/);
  expectStatus(reg.build(), 0);
  assert.doesNotMatch(reg.text(), /null/);
  expectStatus(reg.check(), 0);
});

test('a homepage removed from the manifest disappears from the index', (t) => {
  const reg = built(t);
  reg.write(ID, manifest(ID, { homepage: undefined }));
  expectStatus(reg.build(), 0);
  assert.equal('homepage' in reg.entries()[0], false);
});

const drift = {
  'version changed in the manifest only': (reg) => reg.write(ID, manifest(ID, { version: '2.0.0' })),
  'entry missing': (reg) => reg.write('com.example.second', manifest('com.example.second')),
  'surplus entry': (reg) =>
    reg.editEntry((e, index) => index.plugins.push({ ...e, id: 'com.example.ghost' })),
  'unknown field': (reg) => reg.editEntry((e) => (e.extra = 'x')),
};
for (const [name, change] of Object.entries(drift)) {
  test(`--check fails without writing: ${name}`, (t) => {
    const reg = built(t);
    change(reg);
    const before = reg.text();
    expectStatus(reg.check(), 1);
    assert.equal(reg.text(), before);
  });
}

test('--check fails and creates nothing if index.json is missing', (t) => {
  const reg = fixture(t);
  expectStatus(reg.check(), 1);
  assert.equal(existsSync(reg.indexPath), false);
});

test('an unknown argument is rejected without writing', (t) => {
  const reg = fixture(t);
  expectStatus(reg.run('build-index.mjs', '--chek'), 1);
  assert.equal(existsSync(reg.indexPath), false);
});

const broken = {
  'broken manifest': (reg) => reg.write(ID, '{ nope'),
  'manifest that is not an object': (reg) => reg.write(ID, '[]'),
  'directory without manifest': (reg) => reg.mkdir('com.example.empty'),
  'directory name differs from id': (reg) => reg.write('com.example.impostor', manifest(ID)),
  'broken index': (reg) => writeFileSync(reg.indexPath, '{ nope'),
  'index without plugins array': (reg) => writeFileSync(reg.indexPath, '{"plugins": {}}'),
  'duplicate id in the index': (reg) => reg.editEntry((e, index) => index.plugins.push({ ...e })),
};
for (const [name, change] of Object.entries(broken)) {
  test(`build-index fails and leaves index.json untouched: ${name}`, (t) => {
    const reg = built(t);
    change(reg);
    const before = readFileSync(reg.indexPath);
    expectStatus(reg.build(), 1);
    assert.deepEqual(readFileSync(reg.indexPath), before);
  });
}

test('a removed plugin is dropped with a notice', (t) => {
  const reg = built(t, { [ID]: manifest(), 'com.example.second': manifest('com.example.second') });
  reg.removeDir('com.example.second');
  const result = reg.build();
  expectStatus(result, 0);
  assert.match(result.output, /com\.example\.second: no manifest any more/);
  assert.equal(reg.entries().length, 1);
});

for (const permissions of [['READ_FS'], ['FS_READ'], ['fs.delete'], 'fs.read']) {
  test(`rejects permissions ${JSON.stringify(permissions)}`, (t) => {
    const reg = fixture(t, { [ID]: manifest(ID, { permissions }) });
    expectStatus(reg.validate(), 1);
    expectStatus(reg.scan(), 1);
  });
}

test('scan-permissions fails for a directory without manifest', (t) => {
  const reg = fixture(t);
  reg.mkdir('com.example.empty');
  expectStatus(reg.scan(), 1);
});

for (const permission of ['fs.write', 'network.http', 'process.exec']) {
  test(`scan-permissions warns about ${permission}`, (t) => {
    const reg = fixture(t, { [ID]: manifest(ID, { permissions: [permission] }) });
    const result = reg.scan();
    expectStatus(result, 0);
    assert.match(result.output, /HIGH-RISK/);
  });
}

for (const id of ['a-b.c', 'mytheme', 'dev.kuml.plugins.reverse-csharp']) {
  test(`accepts plugin id ${id}`, (t) => {
    const reg = built(t, { [id]: manifest(id) });
    expectStatus(reg.validate(id), 0);
  });
}

for (const id of ['a--b', 'a-', '.a', 'a..b', 'a.-b', 'A.b', '../x', 'a/b', 'a.1b']) {
  test(`rejects plugin id ${id}`, (t) => {
    // The id is only written into the manifest: several of these are not usable directory names.
    const reg = fixture(t, { [ID]: manifest(id) });
    const result = reg.validate();
    expectStatus(result, 1);
    assert.match(result.output, /\/id must match pattern/);
  });
}

const invalidManifests = {
  'javascript: homepage': { homepage: 'javascript:alert(1)' },
  'empty homepage': { homepage: '' },
  'null homepage': { homepage: null },
  'empty extensions': { extensions: [] },
};
for (const [name, overrides] of Object.entries(invalidManifests)) {
  test(`rejects manifest with ${name}`, (t) => {
    const reg = fixture(t, { [ID]: manifest(ID, overrides) });
    expectStatus(reg.validate(), 1);
    expectStatus(reg.build(), 1);
    assert.equal(existsSync(reg.indexPath), false);
  });
}

const invalidRegistryFields = {
  'short sha256': { sha256: 'abc' },
  'lower-case key status': {
    signingKeys: [{ publicKey: 'QUJD', keyId: 'k', validFrom: '2026-01-01', status: 'active' }],
  },
  'key without validFrom': { signingKeys: [{ publicKey: 'QUJD', keyId: 'k' }] },
  'rating above 5': { rating: 6 },
};
for (const [name, fields] of Object.entries(invalidRegistryFields)) {
  test(`build-index rejects ${name}`, (t) => {
    const reg = built(t);
    reg.editEntry((e) => Object.assign(e, fields));
    const before = reg.text();
    expectStatus(reg.build(), 1);
    assert.equal(reg.text(), before);
  });
}

const badDownloads = [
  '/evil.example/x.jar',
  '//evil.example/x.jar',
  '\\\\evil.example\\x.jar',
  'http://evil.example/x.jar',
  'javascript:alert(1)',
  'https://plugins.kuml.dev@evil.example/x.jar',
  'https://evil.example/a/../x.jar',
  '../../../../x',
  `plugins/${ID}/releases/../../x`,
  `plugins/${ID}/releases/%2e%2e/x`,
  `plugins/${ID}/releases//x`,
  'plugins/com.example.other/releases/',
];
for (const downloads of badDownloads) {
  test(`rejects downloads ${downloads}`, (t) => {
    const reg = built(t);
    reg.editEntry((e) => (e.downloads = downloads));
    const before = reg.text();
    expectStatus(reg.build(), 1);
    expectStatus(reg.check(), 1);
    assert.equal(reg.text(), before);
  });
}

for (const downloads of [`plugins/${ID}/releases/x-1.0.0.jar`, 'https://github.com/example/x/releases/download/v1/x.jar']) {
  test(`keeps and warns about downloads ${downloads}`, (t) => {
    const reg = built(t);
    reg.editEntry((e) => (e.downloads = downloads));
    for (const result of [reg.build(), reg.check()]) {
      expectStatus(result, 0);
      assert.match(result.output, /downloads differs from the default/);
    }
    assert.equal(reg.entries()[0].downloads, downloads);
  });
}

test('the default downloads value does not warn', (t) => {
  const reg = built(t);
  assert.doesNotMatch(reg.check().output, /downloads differs/);
});
