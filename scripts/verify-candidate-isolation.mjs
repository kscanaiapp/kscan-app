#!/usr/bin/env node
/**
 * B42-GATE-01: start the certified bundle in isolation and check its contract.
 * Needs no credential and reaches no hosted project.
 *
 *   node scripts/verify-candidate-isolation.mjs <gate report.json> <bundle dir> [function...]
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadCertifiedArtifact, proveInIsolation } from './lib/certified-artifact.mjs';

const [reportPath, bundleDir, ...only] = process.argv.slice(2);
const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
const { bundler } = JSON.parse(fs.readFileSync('config/edge-bundle-dependency-certification.json', 'utf8'));
const config = fs.readFileSync('supabase/config.toml', 'utf8').replace(/\r/g, '');
const declaredJwt = (name) => ({ true: true, false: false })[new RegExp(`\\[functions\\.${name}\\]\nverify_jwt = (true|false)`).exec(config)?.[1]];
const results = report.results.filter((row) => !only.length || only.includes(row.functionName));
if (report.verdict !== 'PASS' || !results.length) throw new Error('A passing deploy-bundle gate report is required');
let failed = 0;
for (const { functionName, facts } of results) {
  try {
    const artifact = loadCertifiedArtifact({ bundlePath: path.resolve(bundleDir, `${functionName}.eszip`), expectedEzbrSha256: facts.expectedEzbrSha256 });
    const proof = await proveInIsolation({ artifact, functionName, verifyJwt: declaredJwt(functionName),
      image: bundler.image, imageDigest: bundler.imageRepoDigest });
    console.log(`PASS  ${functionName}  ezbr ${proof.ezbr_sha256}  ${proof.probes.map((p) => `${p.name}=${p.status}${p.decided_live ? ` (${p.decided_live} decides)` : ''}`).join(' ')}`);
  } catch (error) { failed += 1; console.log(`FAIL  ${functionName}  ${error.message}`); }
}
console.log(`Candidate isolation: ${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
