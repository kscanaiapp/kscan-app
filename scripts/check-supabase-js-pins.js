#!/usr/bin/env node
'use strict';

/**
 * Supabase JS dependency pin governance (Build 42 dependency reproducibility).
 *
 * WHY. The backend imported `npm:@supabase/supabase-js@2` -- a floating major
 * with no committed lock. Deno resolved it to whatever the registry published
 * last, so the deployed graph changed without any source change. It already
 * caused one incident (2.111.0 stopped sending a new-format service key as a
 * Bearer token; see _shared/deletion/appleRevocation.ts) and it made the
 * account-deletion worker's tests pass or fail depending on which other files
 * shared the Deno graph (2.120.0 changed `auth.admin.deleteUser`).
 *
 * WHAT. Within the governed backend dependency scope this check fails when:
 *   1. any import / dynamic import / re-export / type import of
 *      `@supabase/supabase-js` under supabase/functions does not name exactly
 *      GOVERNED_VERSION through `npm:` (floating major/minor, caret/tilde
 *      ranges, unversioned, esm.sh / CDN / jsr / deno.land URLs all fail);
 *   2. a Deno configuration or import map in that scope maps supabase-js to
 *      anything other than `npm:@supabase/supabase-js@GOVERNED_VERSION`;
 *   3. the governed backend lock (config/deno-backend.lock) is missing, maps a
 *      supabase-js specifier to another version, records a second supabase-js
 *      version, or records the root package.json (mobile) dependencies.
 *
 * OUT OF SCOPE, deliberately. The root package.json / package-lock.json are the
 * MOBILE app's separately governed npm authority and are never read here.
 * Comments and documentation are not imports and are never flagged.
 *
 * CHANGING THE VERSION is a reviewed change: update GOVERNED_VERSION, every
 * specifier, then `node scripts/run-backend-tests.js --update-lock`, and
 * commit all three together.
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const GOVERNED_VERSION = '2.105.4';
const PACKAGE = '@supabase/supabase-js';
const FUNCTIONS_DIR = 'supabase/functions';
const BACKEND_LOCK = 'config/deno-backend.lock';
const CONFIG_NAMES = new Set(['deno.json', 'deno.jsonc', 'import_map.json']);
const SOURCE_EXT = /\.(?:ts|tsx|js|mjs|mts|jsx)$/;

/**
 * Approved exceptions: { path, reason, approvedBy }. A path listed here is
 * skipped by rule 1 only. Adding one requires management approval recorded in
 * the PR that adds it. Intentionally empty.
 */
const EXCEPTIONS = [];

/** Strip block and line comments, keeping string literals and line numbers. */
function stripComments(source) {
  let out = '';
  let i = 0;
  let quote = null;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\') { out += next ?? ''; i += 2; continue; }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; out += ch; i += 1; continue; }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      const chunk = source.slice(i, end === -1 ? source.length : end + 2);
      out += chunk.replace(/[^\n]/g, ' ');
      i += chunk.length;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') { out += ' '; i += 1; }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

const IMPORT_FORMS = [
  /\b(?:import|export)\b[^'"`;]*?\bfrom\s*(['"`])([^'"`]+)\1/g,
  /\bimport\s*(['"`])([^'"`]+)\1/g,
  /\bimport\s*\(\s*(['"`])([^'"`]+)\1/g,
];

/** Every module specifier in code (not comments) that names supabase-js. */
function supabaseSpecifiers(source) {
  const code = stripComments(source);
  const found = [];
  for (const form of IMPORT_FORMS) {
    form.lastIndex = 0;
    let match;
    while ((match = form.exec(code)) !== null) {
      if (!match[2].includes(PACKAGE)) continue;
      const line = code.slice(0, match.index).split('\n').length;
      found.push({ specifier: match[2], line });
    }
  }
  return found;
}

const isGovernedSpecifier = (specifier) => specifier === `npm:${PACKAGE}@${GOVERNED_VERSION}`;

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function checkTree(root = ROOT) {
  const violations = [];
  const rel = (file) => path.relative(root, file).split(path.sep).join('/');
  const exempt = new Set(EXCEPTIONS.map((e) => e.path));
  let sources = 0;
  let pinned = 0;

  for (const file of walk(path.join(root, FUNCTIONS_DIR))) {
    const name = rel(file);
    const base = path.basename(file);
    if (CONFIG_NAMES.has(base)) {
      let parsed;
      try { parsed = JSON.parse(stripComments(fs.readFileSync(file, 'utf8'))); }
      catch { violations.push(`${name}: unreadable Deno configuration`); continue; }
      for (const [key, value] of Object.entries(parsed.imports ?? {})) {
        if ((key.includes(PACKAGE) || String(value).includes(PACKAGE)) && !isGovernedSpecifier(String(value))) {
          violations.push(`${name}: import map entry "${key}" -> "${value}" is not ${PACKAGE}@${GOVERNED_VERSION}`);
        }
      }
      continue;
    }
    if (!SOURCE_EXT.test(base)) continue;
    sources += 1;
    if (exempt.has(name)) continue;
    for (const { specifier, line } of supabaseSpecifiers(fs.readFileSync(file, 'utf8'))) {
      if (isGovernedSpecifier(specifier)) { pinned += 1; continue; }
      violations.push(`${name}:${line}: "${specifier}" is not the governed "npm:${PACKAGE}@${GOVERNED_VERSION}"`);
    }
  }

  const lockPath = path.join(root, BACKEND_LOCK);
  if (!fs.existsSync(lockPath)) {
    violations.push(`${BACKEND_LOCK}: missing -- the governed backend graph is unlocked`);
  } else {
    let lock;
    try { lock = JSON.parse(fs.readFileSync(lockPath, 'utf8')); }
    catch { lock = null; violations.push(`${BACKEND_LOCK}: not valid JSON`); }
    if (lock) {
      for (const [specifier, resolved] of Object.entries(lock.specifiers ?? {})) {
        if (specifier.startsWith(`npm:${PACKAGE}@`) && resolved !== GOVERNED_VERSION) {
          violations.push(`${BACKEND_LOCK}: ${specifier} resolves to ${resolved}, not ${GOVERNED_VERSION}`);
        }
        if (specifier.startsWith(`npm:${PACKAGE}@`) && specifier !== `npm:${PACKAGE}@${GOVERNED_VERSION}`) {
          violations.push(`${BACKEND_LOCK}: records a non-governed specifier ${specifier}`);
        }
      }
      const versions = Object.keys(lock.npm ?? {}).filter((key) => key.startsWith(`${PACKAGE}@`));
      if (versions.length !== 1 || versions[0] !== `${PACKAGE}@${GOVERNED_VERSION}`) {
        violations.push(`${BACKEND_LOCK}: records ${versions.join(', ') || 'no'} supabase-js package(s); expected exactly ${PACKAGE}@${GOVERNED_VERSION}`);
      }
      if (lock.workspace?.packageJson) {
        violations.push(`${BACKEND_LOCK}: records the root package.json (mobile) dependencies -- regenerate with the governed runner`);
      }
    }
  }

  return { violations, sources, pinned };
}

module.exports = { GOVERNED_VERSION, BACKEND_LOCK, EXCEPTIONS, stripComments, supabaseSpecifiers, checkTree };

if (require.main === module) {
  const { violations, sources, pinned } = checkTree();
  console.log(`Supabase JS pin governance: ${sources} source files scanned, ${pinned} governed imports of ${PACKAGE}@${GOVERNED_VERSION}.`);
  if (violations.length > 0) {
    for (const v of violations) console.error(`FAIL  ${v}`);
    process.exit(1);
  }
  console.log('PASS  no floating supabase-js dependency in the governed backend scope; lock consistent.');
}
