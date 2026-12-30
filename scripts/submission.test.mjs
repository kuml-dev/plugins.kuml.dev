// Tests for the submission form rules, with the patterns of the real manifest schema.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildIssueBody, validateSubmission } from '../src/lib/submission.mjs';

const schema = JSON.parse(readFileSync(new URL('../schema/v1/kuml-plugin.schema.json', import.meta.url), 'utf-8'));
const patterns = {
  id: schema.properties.id.pattern,
  version: schema.properties.version.pattern,
  pluginApiVersion: schema.properties.pluginApiVersion.pattern,
};
const fields = (overrides = {}) => ({
  pluginId: 'com.example.plugin',
  name: 'Plugin',
  category: 'theme',
  version: '1.0.0',
  kumlVersionRange: '',
  pluginApiVersion: '',
  repoUrl: 'https://example.com/repo',
  homepage: '',
  license: 'MIT',
  maintainer: 'tester',
  description: 'Does things.',
  ...overrides,
});
const errorsOf = (overrides) => Object.keys(validateSubmission(fields(overrides), patterns));

test('a minimal submission with empty optional fields is valid', () => {
  assert.deepEqual(errorsOf(), []);
  const body = buildIssueBody(fields());
  assert.doesNotMatch(body, /kUML Version Range|Plugin API version|Homepage/);
  assert.match(body, /Release URL, SHA-256 and size listed, if a release exists/);
});

test('optional values appear in the issue', () => {
  const body = buildIssueBody(fields({ kumlVersionRange: '>=0.61.0', pluginApiVersion: '1.0', homepage: 'https://example.com' }));
  assert.match(body, /\*\*kUML Version Range:\*\* >=0\.61\.0\n- \*\*Plugin API version:\*\* 1\.0\n/);
  assert.match(body, /\*\*Homepage:\*\* https:\/\/example\.com/);
});

test('versions follow the manifest schema', () => {
  assert.deepEqual(errorsOf({ version: '1.2.3-beta.1' }), []);
  for (const version of ['', '1.0', '01.0.0', '1.0.0 ']) assert.deepEqual(errorsOf({ version }), ['version'], version);
});

test('plugin API version is major.minor', () => {
  assert.deepEqual(errorsOf({ pluginApiVersion: '1.0' }), []);
  for (const pluginApiVersion of ['1', '1.0.0', '01.0']) {
    assert.deepEqual(errorsOf({ pluginApiVersion }), ['pluginApiVersion'], pluginApiVersion);
  }
});

test('required fields, URLs and lengths', () => {
  const empty = Object.fromEntries(Object.keys(fields()).map((key) => [key, '']));
  assert.deepEqual(Object.keys(validateSubmission(empty, patterns)), [
    'pluginId', 'name', 'category', 'version', 'repoUrl', 'license', 'maintainer', 'description',
  ]);
  assert.deepEqual(errorsOf({ pluginId: 'A.b', repoUrl: 'nope', homepage: 'nope', description: 'x'.repeat(301) }), [
    'pluginId', 'repoUrl', 'homepage', 'description',
  ]);
});
