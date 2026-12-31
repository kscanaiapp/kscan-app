/**
 * B42-GATE-01: one artifact, proved before it serves.
 *
 * `supabase functions deploy` bundles again and replaces the serving revision in one
 * call, so nothing about the replacement could be checked until customers were on it.
 * The deploy-bundle gate already produces the exact upload on this runner. This module
 * starts those bytes in the pinned edge runtime with no network and no credentials,
 * and then uploads the same bytes: there is no second build to trust.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import bundle from '../edge-bundle-dependency-lib.js';
import { checkProductionContract } from './production-contract-check.mjs';
import { PRODUCTION_PROJECT_REF, STAGING_PROJECT_REF } from './production-helpers.mjs';

const SHA256 = /^[a-f0-9]{64}$/;
const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const EZBR = Buffer.from('EZBR', 'latin1');
const PORT = 9000;
const digest = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** The certified bytes, or a refusal. `body` is exactly what may be uploaded. */
export function loadCertifiedArtifact({ bundlePath, expectedEzbrSha256 }) {
  if (!SHA256.test(expectedEzbrSha256 || '')) throw new Error('Certified artifact digest is required');
  if (!bundlePath || !fs.existsSync(bundlePath)) throw new Error('Certified bundle is missing from this runner');
  const eszip = fs.readFileSync(bundlePath);
  const body = bundle.ezbrBody(eszip);
  if (digest(body) !== expectedEzbrSha256) throw new Error('Retained bundle is not the one the deploy-bundle gate certified');
  return { bundlePath, body, ezbrSha256: expectedEzbrSha256, eszipSha256: digest(eszip) };
}

function docker(args, options = {}) {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024, ...options });
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

function parseHttp(raw) {
  const split = raw.indexOf('\r\n\r\n');
  const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(raw)?.[1]);
  if (split < 0 || !status) return null;
  const body = raw.slice(split + 4);
  return new Response([204, 304].includes(status) ? null : body, { status });
}

/**
 * Starts the artifact and holds it to the same contract the live check applies.
 * The container has no network, no host access beyond the bundle, and no secret.
 */
export async function proveInIsolation({ artifact, functionName, verifyJwt, image, imageDigest, run = docker, wait = pause,
  attempts = 60 }) {
  if (!SLUG.test(functionName || '')) throw new Error('Refusing function name');
  if (typeof verifyJwt !== 'boolean') throw new Error('Authentication posture must be explicit');
  if (!/^sha256:[a-f0-9]{64}$/.test(imageDigest || '')) throw new Error('The certified edge runtime digest is required');
  const name = `kscan-candidate-${crypto.randomBytes(6).toString('hex')}`;
  const started = run(['run', '--detach', '--name', name, '--network', 'none', '--read-only', '--tmpfs', '/tmp',
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--memory', '2g',
    '--volume', `${artifact.bundlePath}:/candidate.eszip:ro`,
    '--env', `SUPABASE_URL=http://127.0.0.1:9`, '--env', 'SUPABASE_ANON_KEY=isolated', '--env', 'SUPABASE_SERVICE_ROLE_KEY=isolated',
    `${image.replace(/:[^/:]*$/, '')}@${imageDigest}`,
    'start', '--main-service', '/candidate.eszip', '--port', String(PORT)]);
  try {
    if (started.status !== 0) throw new Error('Candidate could not be started in isolation');
    const inside = run(['exec', name, 'sha256sum', '/candidate.eszip']);
    if (inside.stdout.split(' ')[0] !== artifact.eszipSha256) throw new Error('Isolated candidate is not the certified bundle');
    let ready = false;
    for (let i = 0; i < attempts && !ready; i += 1) {
      ready = run(['exec', name, 'bash', '-c', `exec 3<>/dev/tcp/127.0.0.1/${PORT}`]).status === 0;
      if (!ready) await wait(500);
    }
    if (!ready) throw new Error('Isolated candidate never accepted a connection');
    // The request travels on stdin, so nothing in it is ever read as shell.
    const fetchImpl = async (url, { method, headers = {}, body = '' }) => {
      const head = [`${method} / HTTP/1.0`, 'Host: isolated', ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
        `Content-Length: ${Buffer.byteLength(body)}`].join('\r\n');
      const answer = run(['exec', '--interactive', name, 'bash', '-c',
        `exec 3<>/dev/tcp/127.0.0.1/${PORT}; cat >&3; timeout 15 cat <&3`], { input: `${head}\r\n\r\n${body}` });
      const response = parseHttp(answer.stdout);
      if (!response) throw new Error('No response');
      return response;
    };
    const contract = await checkProductionContract({ functionName, url: 'http://isolated', anonKey: 'isolated', verifyJwt, fetchImpl });
    // Who refuses an anonymous caller is only partly the bundle's to show. With JWT
    // verification on, the platform gateway does; and a function that needs its live
    // secret fails closed with 503 here. The live check still requires 401 or 403.
    const probes = contract.probes.map((probe) => {
      const decidedLive = probe.name === 'unauthorized' && !probe.ok && probe.sensitiveFieldsExposed === false &&
        (verifyJwt === true ? 'gateway' : probe.status === 503 && 'live secret');
      return decidedLive ? { ...probe, ok: true, decided_live: decidedLive } : probe;
    });
    const failed = probes.filter((probe) => !probe.ok).map((probe) => `${probe.name}=${probe.status ?? 'no response'}`);
    if (failed.length) throw new Error(`Isolated candidate failed its contract: ${failed.join(', ')}`);
    return { proved: true, ezbr_sha256: artifact.ezbrSha256, runtime: imageDigest, network: 'none', probes };
  } finally {
    run(['rm', '--force', name]);
  }
}

function endpoint(projectRef, route) {
  if (projectRef !== PRODUCTION_PROJECT_REF && projectRef !== STAGING_PROJECT_REF) throw new Error('Refusing unknown project');
  return `https://api.supabase.com/v1/projects/${projectRef}/functions${route}`;
}

/** Selects exactly these bytes. One attempt: an unclear answer is for recovery to settle, not for a retry. */
export async function uploadArtifact({ projectRef, token, functionName, body, ezbrSha256, verifyJwt, entrypointPath, importMapPath,
  exists, fetchImpl = fetch }) {
  if (!token) throw new Error('Protected management credential required');
  if (!SLUG.test(functionName || '')) throw new Error('Refusing function name');
  if (typeof verifyJwt !== 'boolean') throw new Error('Authentication posture must be explicit');
  if (!Buffer.isBuffer(body) || digest(body) !== ezbrSha256) throw new Error('Refusing bytes that do not match their digest');
  const query = new URLSearchParams({ ...(exists ? {} : { slug: functionName, name: functionName }), verify_jwt: String(verifyJwt),
    entrypoint_path: entrypointPath, ...(importMapPath ? { import_map_path: importMapPath } : {}), ezbr_sha256: ezbrSha256 });
  let response;
  try {
    response = await fetchImpl(`${endpoint(projectRef, exists ? `/${functionName}` : '')}?${query}`, {
      method: exists ? 'PATCH' : 'POST', body, redirect: 'error', signal: AbortSignal.timeout(120000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/vnd.denoland.eszip' } });
  } catch { throw new Error('Artifact upload outcome is unknown'); }
  if (response.status !== (exists ? 200 : 201)) throw new Error(`Artifact upload answered ${response.status}`);
  if (!exists && functionName === 'vto-reconcile') return response.json();
}

/** Puts exact bytes back. True only when the platform then reports those bytes and settings as active. */
export async function restoreExactArtifact({ fetchImpl = fetch, ...artifact }) {
  const { projectRef, token, functionName, ezbrSha256, verifyJwt, entrypointPath, importMapPath } = artifact;
  try { await uploadArtifact({ ...artifact, exists: true, fetchImpl }); } catch { /* The platform's record decides. */ }
  try {
    const response = await fetchImpl(endpoint(projectRef, ''), {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
    const live = response.status === 200 && (await response.json()).find((row) => row.slug === functionName);
    return Boolean(live) && live.status === 'ACTIVE' && live.ezbr_sha256 === ezbrSha256 && live.verify_jwt === verifyJwt &&
      live.entrypoint_path === entrypointPath && (live.import_map_path ?? null) === (importMapPath ?? null);
  } catch { return false; }
}

/**
 * The bytes serving now, for an exact restore. Null unless they hash to the digest the
 * platform reports: a digest alone cannot be put back.
 */
export async function fetchServedArtifact({ projectRef, token, functionName, ezbrSha256, fetchImpl = fetch }) {
  if (!SLUG.test(functionName || '') || !SHA256.test(ezbrSha256 || '')) return null;
  try {
    const response = await fetchImpl(endpoint(projectRef, `/${functionName}/body`), {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(120000) });
    if (response.status !== 200) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    const body = bytes.subarray(0, 4).equals(EZBR) ? bytes : bundle.ezbrBody(bytes);
    return digest(body) === ezbrSha256 ? body : null;
  } catch { return null; }
}
