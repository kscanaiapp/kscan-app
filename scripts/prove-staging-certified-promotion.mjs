#!/usr/bin/env node
/**
 * B42-GATE-01 Staging proof. NOT part of any deployment: it promotes a certified bundle
 * on Staging through scripts/lib/certified-artifact.mjs, then restores what was serving.
 *
 * It answers what only the hosted platform can: whether an upload of exact bytes is
 * served under exactly that digest, whether the bytes serving before can be read and put
 * back exactly, and whether callers see an interruption while either happens.
 * It cannot target Production, and calls no provider: only OPTIONS requests are sent.
 *
 *   GATE01_STAGING_PROOF=<function> SUPABASE_ACCESS_TOKEN=... \
 *     node scripts/prove-staging-certified-promotion.mjs <function> <gate report.json> <bundle dir>
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { STAGING_PROJECT_REF } from './lib/production-helpers.mjs';
import { loadCertifiedArtifact, proveInIsolation, uploadArtifact, fetchServedArtifact } from './lib/certified-artifact.mjs';

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

export async function proveOnStaging({ functionName, artifact, runtime, token, fetchImpl = fetch, wait = pause, isolate = proveInIsolation }) {
  const target = { projectRef: STAGING_PROJECT_REF, token, functionName, fetchImpl };
  const read = async () => {
    const response = await fetchImpl(`https://api.supabase.com/v1/projects/${STAGING_PROJECT_REF}/functions/${functionName}`, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
    if (response.status !== 200) throw new Error(`Staging function could not be read: ${response.status}`);
    return response.json();
  };
  const settle = async (digest) => {
    let live;
    for (let i = 0; i < 20; i += 1) { live = await read(); if (live.ezbr_sha256 === digest) break; await wait(500); }
    return live;
  };
  const prior = await read();
  if (prior.status !== 'ACTIVE' || typeof prior.verify_jwt !== 'boolean') throw new Error('Staging function is not in a restorable state');
  if (prior.ezbr_sha256 === artifact.ezbrSha256) throw new Error('Candidate already serves; the proof would show nothing');
  await isolate({ artifact, functionName, verifyJwt: prior.verify_jwt, ...runtime });
  const priorBody = await fetchServedArtifact({ ...target, ezbrSha256: prior.ezbr_sha256 });
  // Without the exact bytes there is no exact way back, so nothing is changed.
  if (!priorBody) return { ok: false, changed: false, prior_bytes_exact: false };

  const statuses = {};
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      let status;
      try { status = (await fetchImpl(`https://${STAGING_PROJECT_REF}.supabase.co/functions/v1/${functionName}`,
        { method: 'OPTIONS', signal: AbortSignal.timeout(15000) })).status; } catch { status = 'no response'; }
      statuses[status] = (statuses[status] ?? 0) + 1;
      await wait(250);
    }
  })();
  const report = { changed: true, prior_bytes_exact: true, prior: prior.ezbr_sha256, candidate: artifact.ezbrSha256 };
  try {
    await uploadArtifact({ ...target, body: artifact.body, ezbrSha256: artifact.ezbrSha256, verifyJwt: prior.verify_jwt, exists: true,
      entrypointPath: pathToFileURL(path.resolve('supabase', 'functions', functionName, 'index.ts')).href });
    const live = await settle(artifact.ezbrSha256);
    report.promoted_exactly = live.ezbr_sha256 === artifact.ezbrSha256 && live.verify_jwt === prior.verify_jwt && live.status === 'ACTIVE';
    await wait(5000);
  } catch (error) { report.promotion_error = error.message; } finally {
    try {
      await uploadArtifact({ ...target, body: priorBody, ezbrSha256: prior.ezbr_sha256, verifyJwt: prior.verify_jwt, exists: true,
        entrypointPath: prior.entrypoint_path, importMapPath: prior.import_map_path });
    } catch (error) { report.restore_error = error.message; }
    const live = await settle(prior.ezbr_sha256);
    report.restored_exactly = live.ezbr_sha256 === prior.ezbr_sha256 && live.verify_jwt === prior.verify_jwt && live.status === 'ACTIVE';
    await wait(5000);
    sampling = false;
    await sampler;
  }
  report.statuses = statuses;
  report.uninterrupted = Object.keys(statuses).length > 0 && Object.keys(statuses).every((status) => /^2\d\d$/.test(status));
  return { ok: Boolean(report.promoted_exactly && report.restored_exactly && report.uninterrupted), ...report };
}

async function main() {
  const [functionName, reportPath, bundleDir] = process.argv.slice(2);
  if (!functionName || process.env.GATE01_STAGING_PROOF !== functionName) throw new Error('GATE01_STAGING_PROOF must name the function');
  const gate = JSON.parse(fs.readFileSync(reportPath, 'utf8')).results.find((row) => row.functionName === functionName && row.ok);
  if (!gate) throw new Error('A passing deploy-bundle gate result is required');
  const { bundler } = JSON.parse(fs.readFileSync('config/edge-bundle-dependency-certification.json', 'utf8'));
  const result = await proveOnStaging({ functionName, token: process.env.SUPABASE_ACCESS_TOKEN,
    runtime: { image: bundler.image, imageDigest: bundler.imageRepoDigest },
    artifact: loadCertifiedArtifact({ bundlePath: path.resolve(bundleDir, `${functionName}.eszip`), expectedEzbrSha256: gate.facts.expectedEzbrSha256 }) });
  console.log(JSON.stringify(result, null, 2));
  if (result.changed && !result.restored_exactly) console.error('CRITICAL: Staging was not restored exactly; redeploy it with the governed Staging deployer');
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
