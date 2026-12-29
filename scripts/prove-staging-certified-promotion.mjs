#!/usr/bin/env node
/**
 * B42-GATE-01 Staging proof. NOT part of any deployment: it promotes one certified bundle
 * on Staging through scripts/lib/certified-artifact.mjs, then restores what was serving.
 * It cannot target Production, and calls no provider: only OPTIONS requests are sent.
 *
 * Three commands, so the way back never depends on the process that made the change:
 *   prepare <state> <function> <gate report.json> <bundle dir>   read only; saves the exact original
 *   run     <state> <gate report.json> <bundle dir>              one replacement, then restores
 *   restore <state>                                              needs only the state directory; safe to repeat
 *
 * All need SUPABASE_ACCESS_TOKEN and GATE01_STAGING_PROOF=<function>. Copy the state
 * directory off the machine between prepare and run.
 *
 * The platform has no compare-and-swap. The live state is read again immediately before
 * each write, and an unrecognised revision is never overwritten, but only holding the
 * Staging deployment window can exclude another writer.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { STAGING_PROJECT_REF } from './lib/production-helpers.mjs';
import { loadCertifiedArtifact, proveInIsolation, uploadArtifact, fetchServedArtifact } from './lib/certified-artifact.mjs';

const SCHEMA = 'gate01-staging-proof-v1';
const CONFIG = ['slug', 'name', 'status', 'verify_jwt', 'entrypoint_path', 'import_map', 'import_map_path', 'ezbr_sha256'];
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const digest = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const config = (row) => Object.fromEntries(CONFIG.map((key) => [key, row?.[key] ?? null]));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function writeDurably(file, bytes) {
  const temporary = `${file}.tmp`;
  const handle = fs.openSync(temporary, 'w', 0o600);
  try { fs.writeSync(handle, bytes); fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
  fs.renameSync(temporary, file);
}

const statePath = (dir) => path.join(dir, 'state.json');
const save = (dir, state) => writeDurably(statePath(dir), Buffer.from(`${JSON.stringify(state, null, 2)}\n`));

/** The saved original, or a refusal. Nothing is written to Staging without this. */
export function loadState(dir) {
  const state = JSON.parse(fs.readFileSync(statePath(dir), 'utf8'));
  const body = fs.readFileSync(path.join(dir, 'original.ezbr'));
  if (state.schema !== SCHEMA || state.project !== STAGING_PROJECT_REF || digest(body) !== state.prior.ezbr_sha256) {
    throw new Error('Saved original does not match its record');
  }
  return { state, body };
}

async function inventory({ token, fetchImpl }) {
  const response = await fetchImpl(`https://api.supabase.com/v1/projects/${STAGING_PROJECT_REF}/functions`, {
    headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
  if (response.status !== 200) throw new Error(`Staging inventory could not be read: ${response.status}`);
  const rows = await response.json();
  if (!Array.isArray(rows) || !rows.length) throw new Error('Staging inventory is unreadable');
  return rows;
}

const others = (rows, functionName) => Object.fromEntries(rows.filter((row) => row.slug !== functionName)
  .map((row) => [row.slug, { version: row.version, ...config(row) }]).sort(([a], [b]) => (a < b ? -1 : 1)));

async function until(read, accept, { wait, attempts = 20, ms = 500 }) {
  let last = null;
  for (let i = 0; i < attempts; i += 1) {
    // A failed read is not evidence of anything, so it only costs an attempt.
    try { last = await read(); if (accept(last)) return last; } catch { /* read again */ }
    await wait(ms);
  }
  return last;
}

/** OPTIONS only. Always stops: on request, at its deadline, or by abandoning a request that hangs. */
export function startSampler({ functionName, fetchImpl, wait = pause, limitMs = 15 * 60 * 1000 }) {
  const controller = new AbortController();
  const samples = [];
  const deadline = Date.now() + limitMs;
  let phase = 'baseline';
  const loop = (async () => {
    while (!controller.signal.aborted && Date.now() < deadline) {
      const sample = { at: Date.now(), phase };
      try {
        sample.status = (await fetchImpl(`https://${STAGING_PROJECT_REF}.supabase.co/functions/v1/${functionName}`,
          { method: 'OPTIONS', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) })).status;
      } catch { if (controller.signal.aborted) break; sample.status = 'no response'; }
      samples.push(sample);
      await wait(250);
    }
  })();
  return {
    phase(name) { phase = name; },
    async stop() {
      controller.abort();
      let timer;
      await Promise.race([loop, new Promise((resolve) => { timer = setTimeout(resolve, 2000); })]);
      clearTimeout(timer);
      const statuses = {};
      for (const row of samples) { statuses[row.phase] ??= {}; statuses[row.phase][row.status] = (statuses[row.phase][row.status] ?? 0) + 1; }
      return { samples: samples.length, statuses,
        longest_gap_ms: samples.slice(1).reduce((most, row, i) => Math.max(most, row.at - samples[i].at), 0),
        every_sample_answered: samples.length > 0 && samples.every((row) => row.status >= 200 && row.status < 300) };
    },
  };
}

export async function prepare({ dir, functionName, artifact, runtime, token, fetchImpl = fetch, isolate = proveInIsolation }) {
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error('State directory is already in use; one trial per directory');
  const rows = await inventory({ token, fetchImpl });
  const live = rows.find((row) => row.slug === functionName);
  if (!live || live.status !== 'ACTIVE' || typeof live.verify_jwt !== 'boolean' || !live.entrypoint_path) {
    throw new Error('Staging function is not in a restorable state');
  }
  if (live.ezbr_sha256 === artifact.ezbrSha256) throw new Error('Candidate already serves; the proof would show nothing');
  const isolation = await isolate({ artifact, functionName, verifyJwt: live.verify_jwt, ...runtime });
  const body = await fetchServedArtifact({ projectRef: STAGING_PROJECT_REF, token, functionName, ezbrSha256: live.ezbr_sha256, fetchImpl });
  if (!body) throw new Error('The exact original could not be read, so there is no exact way back');
  fs.mkdirSync(dir, { recursive: true });
  writeDurably(path.join(dir, 'original.ezbr'), body);
  save(dir, { schema: SCHEMA, project: STAGING_PROJECT_REF, function: functionName, phase: 'prepared', prior: config(live),
    prior_version: live.version, prior_updated_at: live.updated_at ?? null, others: others(rows, functionName),
    candidate: artifact.ezbrSha256, isolation });
  return loadState(dir).state;
}

/** Puts the saved original back. Uses nothing but the state directory, and may be run again at any time. */
export async function restore({ dir, token, fetchImpl = fetch, wait = pause }) {
  const { state, body } = loadState(dir);
  const read = async () => (await inventory({ token, fetchImpl })).find((row) => row.slug === state.function) ?? null;
  const restored = (row) => same(config(row), state.prior);
  const settled = { wait };
  let live = await until(read, (row) => row !== null, settled);
  if (!live) return { restored_exactly: false, reason: 'Staging could not be read; run restore again' };
  // An upload whose answer was lost can still land, so an unchanged revision is watched before it is believed.
  if (state.phase === 'replacing' && restored(live) && live.version === state.prior_version) {
    live = await until(read, (row) => row.version !== state.prior_version, { wait, attempts: 60, ms: 2000 }) ?? live;
  }
  let uploads = 0;
  while (!restored(live) && uploads < 3) {
    if (![state.prior.ezbr_sha256, state.candidate].includes(live.ezbr_sha256)) {
      return { restored_exactly: false, uploads, live: config(live), reason: 'Another revision is serving; it was not overwritten' };
    }
    uploads += 1;
    try {
      await uploadArtifact({ projectRef: STAGING_PROJECT_REF, token, functionName: state.function, body, fetchImpl,
        ezbrSha256: state.prior.ezbr_sha256, verifyJwt: state.prior.verify_jwt, exists: true,
        entrypointPath: state.prior.entrypoint_path, importMapPath: state.prior.import_map_path });
    } catch { /* The platform's own record, read next, decides what happened. */ }
    live = await until(read, restored, settled) ?? live;
  }
  const differs = CONFIG.filter((key) => config(live)[key] !== state.prior[key]);
  const ok = differs.length === 0;
  let unrelated = null;
  try { unrelated = same(others(await inventory({ token, fetchImpl }), state.function), state.others); } catch { /* reported as unknown */ }
  if (ok) save(dir, { ...state, phase: state.phase === 'prepared' ? 'prepared' : 'restored' });
  return { restored_exactly: ok, uploads, differs, version: live.version, prior_version: state.prior_version, unrelated_functions_unchanged: unrelated };
}

export async function run({ dir, artifact, token, fetchImpl = fetch, wait = pause }) {
  const { state } = loadState(dir);
  // The phase is on disk before the upload, so a second run cannot repeat an uncertain one.
  if (state.phase !== 'prepared') throw new Error(`This trial already reached "${state.phase}"; use restore`);
  if (artifact.ezbrSha256 !== state.candidate) throw new Error('Candidate is not the one that was prepared');
  const report = { function: state.function, prior: state.prior, candidate: state.candidate };
  const sampler = startSampler({ functionName: state.function, fetchImpl, wait });
  try {
    await wait(5000);
    const rows = await inventory({ token, fetchImpl });
    const live = rows.find((row) => row.slug === state.function);
    if (!same(config(live), state.prior) || live.version !== state.prior_version || (live.updated_at ?? null) !== state.prior_updated_at ||
        !same(others(rows, state.function), state.others)) {
      throw new Error('Staging changed after it was captured; nothing was replaced');
    }
    save(dir, { ...state, phase: 'replacing' });
    sampler.phase('candidate');
    try {
      await uploadArtifact({ projectRef: STAGING_PROJECT_REF, token, functionName: state.function, body: artifact.body, fetchImpl,
        ezbrSha256: artifact.ezbrSha256, verifyJwt: state.prior.verify_jwt, exists: true,
        entrypointPath: state.prior.entrypoint_path, importMapPath: state.prior.import_map_path });
    } catch (error) { report.upload_error = error.message; }
    const expected = { ...state.prior, ezbr_sha256: state.candidate };
    const read = async () => (await inventory({ token, fetchImpl })).find((row) => row.slug === state.function) ?? null;
    const served = await until(read, (row) => same(config(row), expected), { wait });
    report.served = config(served);
    report.promoted_exactly = same(report.served, expected);
    // One writer moves the version by exactly one.
    report.only_writer = served?.version === state.prior_version + 1;
    await wait(5000);
  } finally {
    if (JSON.parse(fs.readFileSync(statePath(dir), 'utf8')).phase === 'replacing') {
      sampler.phase('restored');
      try { report.restore = await restore({ dir, token, fetchImpl, wait }); } catch (error) { report.restore = { restored_exactly: false, reason: error.message }; }
      try { await wait(5000); } catch { /* sampling only */ }
    }
    report.availability = await sampler.stop();
  }
  report.ok = Boolean(report.promoted_exactly && report.only_writer && !report.upload_error && report.restore?.restored_exactly &&
    report.restore.unrelated_functions_unchanged && report.availability.every_sample_answered);
  writeDurably(path.join(dir, 'report.json'), Buffer.from(`${JSON.stringify(report, null, 2)}\n`));
  return report;
}

async function main() {
  const [command, dir, ...rest] = process.argv.slice(2);
  const token = process.env.SUPABASE_ACCESS_TOKEN;
  if (!['prepare', 'run', 'restore'].includes(command) || !dir || !token) throw new Error('Usage: prepare|run|restore <state directory> ...');
  const functionName = command === 'prepare' ? rest.shift() : loadState(dir).state.function;
  if (process.env.GATE01_STAGING_PROOF !== functionName) throw new Error('GATE01_STAGING_PROOF must name the function');
  let result;
  if (command === 'restore') result = await restore({ dir, token });
  else {
    const [reportPath, bundleDir] = rest;
    const gate = JSON.parse(fs.readFileSync(reportPath, 'utf8')).results.find((row) => row.functionName === functionName && row.ok);
    if (!gate) throw new Error('A passing deploy-bundle gate result is required');
    const artifact = loadCertifiedArtifact({ bundlePath: path.resolve(bundleDir, `${functionName}.eszip`), expectedEzbrSha256: gate.facts.expectedEzbrSha256 });
    const { bundler } = JSON.parse(fs.readFileSync('config/edge-bundle-dependency-certification.json', 'utf8'));
    result = command === 'prepare'
      ? await prepare({ dir, functionName, artifact, token, runtime: { image: bundler.image, imageDigest: bundler.imageRepoDigest } })
      : await run({ dir, artifact, token });
  }
  console.log(JSON.stringify(result, null, 2));
  const restored = command === 'run' ? result.restore?.restored_exactly : result.restored_exactly;
  if (command !== 'prepare' && !restored) console.error('CRITICAL: Staging is not confirmed as restored. Stop other deployments and run the restore command again.');
  process.exitCode = (command === 'run' ? result.ok : command === 'restore' ? restored : true) ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
