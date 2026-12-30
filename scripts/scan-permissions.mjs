#!/usr/bin/env node
/**
 * Scan all plugin manifests for unknown or high-risk permissions.
 * Fails (exit 1) on a missing or unreadable manifest, a "permissions" value that is
 * not an array, or a permission that the manifest schema does not allow.
 *
 * Usage: node scripts/scan-permissions.mjs
 *
 * The known set is the enum in schema/v1/kuml-plugin.schema.json. It mirrors the keys
 * of PERMISSION_DESCRIPTIONS in the kUML CLI (the dotted form, e.g. "fs.read"), not
 * the names of the PluginPermission enum constants.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { HIGH_RISK_PERMISSIONS as HIGH_RISK } from './lib/releases.mjs';

const schema = JSON.parse(readFileSync(new URL('../schema/v1/kuml-plugin.schema.json', import.meta.url), 'utf-8'));
const KNOWN_PERMISSIONS = new Set(schema.properties.permissions.items.enum);

// Permissions that require a manual review comment in the PR
for (const perm of HIGH_RISK) {
  if (!KNOWN_PERMISSIONS.has(perm)) {
    console.error(`❌ high-risk permission "${perm}" is not in the schema enum`);
    process.exit(1);
  }
}

const pluginsDir = resolve(process.cwd(), 'public/plugins');
let errors = 0;
let warnings = 0;

for (const entry of readdirSync(pluginsDir).sort()) {
  const dir = join(pluginsDir, entry);
  if (!statSync(dir).isDirectory()) continue;

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(dir, 'kuml-plugin.json'), 'utf-8'));
  } catch (e) {
    console.error(`❌ ${entry} — cannot read/parse kuml-plugin.json: ${e.message}`);
    errors++;
    continue;
  }

  const permissions = manifest?.permissions;
  if (!Array.isArray(permissions)) {
    console.error(`❌ ${entry} — "permissions" is missing or not an array`);
    errors++;
    continue;
  }

  if (permissions.length === 0) {
    console.log(`✅ ${entry} — no permissions requested`);
    continue;
  }

  let pluginOk = true;
  for (const perm of permissions) {
    if (!KNOWN_PERMISSIONS.has(perm)) {
      console.error(`❌ ${entry} — UNKNOWN permission: ${JSON.stringify(perm)} (not allowed by the manifest schema)`);
      errors++;
      pluginOk = false;
    } else if (HIGH_RISK.has(perm)) {
      console.warn(`⚠️  ${entry} — HIGH-RISK permission: "${perm}" — manual review required`);
      warnings++;
    }
  }

  if (pluginOk) {
    console.log(`✅ ${entry} — permissions: [${permissions.join(', ')}]`);
  }
}

if (errors > 0) {
  console.error(`\n❌ Permission scan FAILED — ${errors} error(s), ${warnings} warning(s)`);
  process.exit(1);
} else {
  console.log(`\n✅ Permission scan PASSED — ${warnings} high-risk permission(s) require manual review`);
  process.exit(0);
}
