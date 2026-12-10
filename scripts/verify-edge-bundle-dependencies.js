#!/usr/bin/env node
/**
 * Fail-closed deployment-bundle dependency gate (Build 42, DEP-R1).
 *
 * Builds each named Edge Function with the SAME bundler the governed deploy
 * uses (the edge-runtime image pinned in Supabase CLI 2.109.1, run through
 * Docker with only supabase/ mounted, as `supabase functions deploy` does). It
 * then judges the resulting eszip with scripts/edge-bundle-dependency-lib.js
 * against the certified lock, the edge-function manifest, the candidate tree
 * and config/edge-bundle-dependency-certification.json.
 *
 * It never deploys and needs no credentials. Exit 0 only when every requested
 * function's bundle passes. Any failure, including a missing tool, a failed
 * bundle or missing evidence, exits non-zero.
 *
 * Usage:
 *   node scripts/verify-edge-bundle-dependencies.js --function scan-identify
 *   node scripts/verify-edge-bundle-dependencies.js --all
 *   node scripts/verify-edge-bundle-dependencies.js --function <name> --eszip <path>   # judge an existing bundle
 *   node scripts/verify-edge-bundle-dependencies.js --all --write-certification        # governed re-certification
 *   ... [--report <file.json>] [--keep-bundles <dir>]
 *
 * --write-certification rewrites config/edge-bundle-dependency-certification.json
 * from fresh bundles. It refuses unless every bundle already passes the lock,
 * governed-version, source-identity and bundler-identity checks, so it cannot
 * certify a graph the test suite never ran. Review its diff like a lock change.
 *
 * LIMITATION (recorded, not hidden): `supabase functions deploy` re-bundles on
 * its own after this gate. This gate proves what the governed bundler produces
 * from this exact source at gate time, on the same runner, immediately before
 * deploy. It does not prove the uploaded artifact is byte-identical to the
 * verified one.
 *
 * Exit codes: 0 pass, 1 verification failure, 2 usage error, 3 tooling failure.
 */

'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const lib = require('./edge-bundle-dependency-lib.js');
const { GOVERNED_VERSION, BACKEND_LOCK } = require('./check-supabase-js-pins.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const CERTIFICATION_PATH = path.join('config', 'edge-bundle-dependency-certification.json');
const MANIFEST_PATH = path.join('config', 'edge-function-manifest.json');
const CERTIFICATION_SCHEMA = 'edge-bundle-dependency-certification-v1';
const BUNDLE_TIMEOUT_MS = 10 * 60 * 1000;

function usage(message) {
  console.error(`usage error: ${message}`);
  process.exit(2);
}

function parseArgs(argv) {
  const out = { functions: [], all: false, eszip: null, write: false, report: null, keep: null, root: REPO_ROOT };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const v = argv[i + 1];
      if (!v || v.startsWith('--')) usage(`${arg} needs a value`);
      i += 1;
      return v;
    };
    if (arg === '--function') out.functions.push(value());
    else if (arg === '--all') out.all = true;
    else if (arg === '--eszip') out.eszip = value();
    else if (arg === '--write-certification') out.write = true;
    else if (arg === '--report') out.report = value();
    else if (arg === '--keep-bundles') out.keep = value();
    else if (arg === '--root') out.root = path.resolve(value());
    else usage(`unknown argument ${arg}`);
  }
  if (!out.all && out.functions.length === 0) usage('name --function <name> or --all');
  if (out.eszip && (out.all || out.functions.length !== 1)) usage('--eszip judges exactly one --function');
  if (out.write && !out.all) usage('--write-certification requires --all');
  if (out.write && out.eszip) usage('--write-certification bundles fresh; it does not accept --eszip');
  for (const fn of out.functions) if (!/^[a-z0-9][a-z0-9-]*$/.test(fn)) usage(`refusing function name ${JSON.stringify(fn)}`);
  return out;
}

function readJson(root, rel) {
  return JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
}

function run(cmd, args, options = {}) {
  return spawnSync(cmd, args, { encoding: 'utf8', shell: false, maxBuffer: 64 * 1024 * 1024, ...options });
}

/** Candidate source identity: HEAD SHA, and no uncommitted change that a bundle could pick up. */
function candidateIdentity(root) {
  const head = run('git', ['-C', root, 'rev-parse', 'HEAD']);
  if (head.status !== 0) return { ok: false, reason: 'git rev-parse HEAD failed: candidate source identity cannot be established' };
  const status = run('git', ['-C', root, 'status', '--porcelain', '--untracked-files=all', '--', 'supabase', 'config']);
  if (status.status !== 0) return { ok: false, reason: 'git status failed: candidate cleanliness cannot be established' };
  const dirty = status.stdout.split('\n').filter(Boolean);
  if (dirty.length) return { ok: false, sha: head.stdout.trim(), reason: `uncommitted changes under supabase/ or config/: ${dirty.slice(0, 5).join('; ')}` };
  return { ok: true, sha: head.stdout.trim() };
}

function fileDigests(root, specifiers) {
  const out = {};
  for (const specifier of specifiers) {
    const rel = `supabase/${specifier}`;
    const abs = path.join(root, ...rel.split('/'));
    if (fs.existsSync(abs)) out[rel] = lib.sha256(fs.readFileSync(abs));
  }
  return out;
}

function bundlerIdentity(image, certifiedDigest) {
  const inspect = run('docker', ['image', 'inspect', image, '--format', '{{json .RepoDigests}}']);
  if (inspect.status !== 0) {
    const pull = run('docker', ['pull', '--quiet', image], { timeout: BUNDLE_TIMEOUT_MS });
    if (pull.status !== 0) return { ok: false, reason: `docker could not provide ${image}: ${(pull.stderr || pull.error || '').toString().trim().slice(0, 300)}` };
    return bundlerIdentity(image, certifiedDigest);
  }
  let digests;
  try { digests = JSON.parse(inspect.stdout.trim()); } catch { return { ok: false, reason: 'docker image inspect returned no RepoDigests' }; }
  const shas = (digests || []).map((d) => d.split('@')[1]).filter(Boolean);
  if (!shas.includes(certifiedDigest)) {
    return { ok: false, reason: `${image} resolves to ${JSON.stringify(shas)}, not the certified ${certifiedDigest}` };
  }
  return { ok: true, digest: certifiedDigest };
}

function bundleFunction(root, image, fn, outDir) {
  const entry = path.join(root, 'supabase', 'functions', fn, 'index.ts');
  if (!fs.existsSync(entry)) return { ok: false, reason: `supabase/functions/${fn}/index.ts does not exist` };
  const output = `${fn}.eszip`;
  // Mount supabase/ only, read-only, as the CLI does: the root deno.json and
  // package.json (the mobile app's) are not part of a deploy bundle.
  const result = run('docker', [
    'run', '--rm',
    '-v', `${path.join(root, 'supabase')}:/work/supabase:ro`,
    '-v', `${outDir}:/out`,
    '-w', '/work',
    image,
    'bundle', '--output', `/out/${output}`, '--entrypoint', `/work/supabase/functions/${fn}/index.ts`,
  ], { timeout: BUNDLE_TIMEOUT_MS });
  const file = path.join(outDir, output);
  if (result.status !== 0 || !fs.existsSync(file)) {
    const detail = `${result.stderr || ''}${result.error ? String(result.error) : ''}`.trim().split('\n').slice(-5).join(' | ');
    return { ok: false, reason: `edge-runtime bundle failed (exit ${result.status}): ${detail.slice(0, 600)}` };
  }
  return { ok: true, file };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = args.root;
  const started = new Date().toISOString();

  let certification;
  let manifest;
  let lock;
  try {
    certification = readJson(root, CERTIFICATION_PATH);
    manifest = readJson(root, MANIFEST_PATH);
    lock = readJson(root, BACKEND_LOCK);
  } catch (error) {
    console.error(`FAIL  required governed evidence is unreadable: ${error.message}`);
    process.exit(1);
  }
  if (certification.schemaVersion !== CERTIFICATION_SCHEMA) {
    console.error(`FAIL  ${CERTIFICATION_PATH} schema ${JSON.stringify(certification.schemaVersion)} is not ${CERTIFICATION_SCHEMA}`);
    process.exit(1);
  }
  if (certification.governedSupabaseJsVersion !== GOVERNED_VERSION) {
    console.error(`FAIL  certification is for supabase-js ${certification.governedSupabaseJsVersion}, governance requires ${GOVERNED_VERSION}`);
    process.exit(1);
  }
  const manifestFunctions = new Map(manifest.parity.functions.map((fn) => [fn.name, fn]));
  const names = args.all ? [...manifestFunctions.keys()].sort() : args.functions;

  const report = {
    tool: 'verify-edge-bundle-dependencies',
    started,
    bundler: certification.bundler,
    governedSupabaseJsVersion: GOVERNED_VERSION,
    candidate: null,
    results: [],
    verdict: 'FAIL',
  };
  const finish = (code) => {
    report.finished = new Date().toISOString();
    if (args.report) fs.writeFileSync(args.report, `${JSON.stringify(report, null, 2)}\n`);
    for (const r of report.results) {
      console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.functionName}${r.facts ? `  bundle ${r.facts.bundleSha256}  npm ${JSON.stringify(r.facts.npmPackages)}` : ''}`);
      for (const p of r.problems || []) console.log(`      ${p.code}: ${p.detail}`);
    }
    console.log(`Bundle dependency gate: ${report.verdict} (${report.results.filter((r) => r.ok).length}/${report.results.length} functions passed)`);
    process.exit(code);
  };

  const identity = candidateIdentity(root);
  report.candidate = identity;
  if (!identity.ok) {
    report.results.push({ functionName: '(candidate)', ok: false, problems: [{ code: 'SOURCE_IDENTITY', detail: identity.reason }] });
    finish(1);
  }

  let outDir = null;
  if (!args.eszip) {
    const bundler = bundlerIdentity(certification.bundler.image, certification.bundler.imageRepoDigest);
    report.bundlerIdentity = bundler;
    if (!bundler.ok) {
      report.results.push({ functionName: '(bundler)', ok: false, problems: [{ code: 'BUNDLER_IDENTITY', detail: bundler.reason }] });
      finish(3);
    }
    outDir = args.keep ? path.resolve(args.keep) : fs.mkdtempSync(path.join(os.tmpdir(), 'kscan-edge-bundles-'));
    fs.mkdirSync(outDir, { recursive: true });
  }

  const freshSummaries = {};
  let toolingFailure = false;
  for (const fn of names) {
    const result = { functionName: fn, ok: false, problems: [] };
    report.results.push(result);
    let file = args.eszip ? path.resolve(args.eszip) : null;
    if (!file) {
      const built = bundleFunction(root, certification.bundler.image, fn, outDir);
      if (!built.ok) {
        result.problems.push({ code: 'BUNDLE_FAILED', detail: built.reason });
        toolingFailure = true;
        continue;
      }
      file = built.file;
    }
    let summary;
    try {
      summary = lib.summarizeBundle(lib.parseEszip(fs.readFileSync(file)));
    } catch (error) {
      result.problems.push({ code: error.code || 'EVIDENCE_MISSING', detail: `bundle could not be read: ${error.message}` });
      continue;
    }
    freshSummaries[fn] = summary;
    const verdict = lib.evaluateBundle({
      functionName: fn,
      summary,
      lock,
      governedSupabaseJsVersion: GOVERNED_VERSION,
      certification: args.write ? null : certification,
      manifestFunction: manifestFunctions.get(fn),
      candidateFileSha256: fileDigests(root, Object.keys(summary.localModules)),
    });
    result.facts = verdict.facts;
    // In re-certification mode only the certification record itself may be
    // absent; every lock, version, source and evidence check still applies.
    result.problems = args.write ? verdict.problems.filter((p) => p.code !== 'FUNCTION_NOT_CERTIFIED') : verdict.problems;
    result.ok = result.problems.length === 0;
  }
  if (!args.keep && outDir) fs.rmSync(outDir, { recursive: true, force: true });

  const allOk = report.results.length > 0 && report.results.every((r) => r.ok);
  if (args.write) {
    if (!allOk) {
      report.verdict = 'FAIL';
      console.error('Refusing to write a certification: at least one bundle fails the lock, version, source or evidence checks.');
      finish(toolingFailure ? 3 : 1);
    }
    const npmContent = {};
    const functions = {};
    for (const fn of names) {
      const s = freshSummaries[fn];
      const roots = [...new Set(s.npmRoots.filter((r) => !r.resolvedPath).map((r) => r.specifier))].sort();
      const packages = s.npmPackages.map((p) => p.id).sort();
      let key = null;
      if (packages.length) {
        key = roots.join('+');
        const record = {
          npmPackages: packages,
          npmFileCount: s.npmFileCount,
          npmContentSha256: s.npmContentSha256,
          packageJsonSha256: s.npmPackageJsonSha256,
        };
        if (npmContent[key] && JSON.stringify(npmContent[key]) !== JSON.stringify(record)) {
          console.error(`Refusing to certify: two bundles with roots ${key} carry different npm content.`);
          finish(1);
        }
        npmContent[key] = record;
      }
      functions[fn] = { npmRoots: roots, npmPackages: packages, npmContent: key };
    }
    const next = {
      ...certification,
      certifiedFromCandidate: identity.sha,
      npmContent,
      functions,
    };
    fs.writeFileSync(path.join(root, CERTIFICATION_PATH), `${JSON.stringify(next, null, 2)}\n`);
    report.verdict = 'CERTIFICATION_WRITTEN';
    console.log(`Wrote ${CERTIFICATION_PATH} for ${names.length} functions.`);
    finish(0);
  }

  report.verdict = allOk ? 'PASS' : 'FAIL';
  finish(allOk ? 0 : (toolingFailure ? 3 : 1));
}

if (require.main === module) main();

module.exports = { parseArgs, candidateIdentity, bundlerIdentity };
