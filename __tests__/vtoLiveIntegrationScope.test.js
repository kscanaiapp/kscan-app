// P3-C scope guard: the mutation boundary this lane is allowed to touch.
//
// WHY THE GUARD ITSELF IS TESTED. The research lanes enforced "no production
// VTO path may change" mechanically. P3-C deliberately reverses that rule, and
// the honest way to reverse it is to replace a blanket denial with a narrow,
// justified allow-list -- not to delete the protection. That only works if the
// replacement actually refuses something, so the matcher and the manifest
// parser are exercised against paths that MUST be rejected, not just against
// the ones this branch happens to touch.
//
// The live diff check runs too, on a lane that has explicitly declared itself
// a VTO enforcement lane. It is not the only assertion here on purpose: a
// guard that can only be proven by the diff it was written against is a guard
// that proves nothing -- which is also why the static half above keeps running
// on branches the live half does not apply to.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const guard = require('../scripts/check-vto-live-integration-scope.js');
const manifest = fs.readFileSync(path.join(ROOT, guard.MANIFEST), 'utf8');
const BUILD35_AUTHORIZED_BACKEND_PATHS = new Set([
  // C011 owner-authorized P3: exact socket-DNS transport and its offline tests.
  'supabase/functions/_shared/net/publicMediaFetch.ts',
  'supabase/functions/_shared/net/publicMediaFetch.test.ts',
  // October 15 owner-authorized Photo VTO paid transaction repair (VTO-001–005).
  // Exact files only; do not permit unrelated backend changes or app.json.
  'supabase/functions/vto-generate/vtoHandler.test.ts',
  'supabase/functions/vto-generate/vtoReservation.ts',
  'supabase/functions/vto-generate/vtoResultValidation.ts',
  'supabase/functions/vto-generate/vtoResultValidation.test.ts',
  'supabase/migrations/20261016001500_vto_attempt_scoped_settlement.sql',
  // Issue #770 source-only repair for replay of a failed accepted task.
  'supabase/migrations/20261123183230_vto_fence_accepted_task_replay.sql',
  'supabase/functions/vto-generate/vtoEntitlement.ts',
  'supabase/functions/vto-generate/vtoGuards.test.ts',
  'supabase/functions/vto-generate/vtoPaidBoundary.test.ts',
  'supabase/functions/vto-generate/providers/aiLabToolsProvider.ts',
  // Build35 hostile-audit C010: exact owner-authorized P3 source repair.
  'supabase/functions/vto-generate/providers/remoteGarmentIntegrity.ts',
  'supabase/functions/vto-generate/providers/remoteGarmentIntegrity.test.ts',
  'supabase/functions/vto-generate/providers/remoteGarmentHandler.test.ts',
  'supabase/functions/vto-generate/vtoContract.ts',
  'supabase/functions/vto-generate/vtoHandler.ts',
  'supabase/functions/vto-generate/vtoOwnedGarment.ts',
  'supabase/functions/vto-generate/vtoOwnedGarment.test.ts',
  'supabase/functions/kplus-offer-redeem/index.ts',
  'supabase/functions/kplus-offer-redeem/offerCodeContract.ts',
  'supabase/functions/kplus-offer-redeem/offerCodeContract.test.ts',
  'supabase/functions/scan-identify/phase2b4CrossPath.test.ts',
  'supabase/functions/_shared/deletion/userDataResources.ts',
  'supabase/migrations/20261004184118_kplus_offer_code_redemption_authority.sql',
  'supabase/config.toml',
  // Build 35 Elise contextual Virtual Try-On (owner brief 2026-10-07). Exact
  // paths, each with its own row and reason in the integration manifest; this
  // is not a `vto-generate/**` grant, and every other backend file stays
  // read-only.
  //   vtoUserSuppliedGarment(.test).ts  the neutral inline-garment source:
  //                                     bounded JPEG, content hash recomputed.
  //   vtoEligibility.ts                 one additive flag that waives the URL
  //                                     rule for a validated inline garment.
  //                                     Category authority is unchanged.
  //   providers/mockProvider(.test).ts  the mock accepts the same request
  //                                     shape the real adapter must decode.
  //   providers/aiLabToolsProvider.test.ts
  //                                     coverage for the adapter's inline route
  //                                     (the adapter itself is listed above).
  //   stylechat-generate/index.ts       four lines of system instruction: Elise
  //                                     does not offer Try It On herself and
  //                                     makes no fit, sizing or body claims.
  //                                     No model action was added: try_on_item
  //                                     is still dropped by actions.ts, which is
  //                                     NOT on this list and was not touched.
  'supabase/functions/vto-generate/vtoUserSuppliedGarment.ts',
  'supabase/functions/vto-generate/vtoUserSuppliedGarment.test.ts',
  'supabase/functions/vto-generate/vtoEligibility.ts',
  'supabase/functions/vto-generate/providers/mockProvider.ts',
  'supabase/functions/vto-generate/providers/mockProvider.test.ts',
  'supabase/functions/vto-generate/providers/aiLabToolsProvider.test.ts',
  'supabase/functions/stylechat-generate/index.ts',
  // VTO 2.1 WARDROBE GAP + INTELLIGENT REPLACEMENT through Elise (owner
  // directive 2026-12-09, "Build 42, VTO 2.1"; PR #796; manifest rows in
  // docs/vto-live-integration-manifest.md). Exact stylechat paths only, both
  // behind default-OFF env flags. This block opens no vto-generate file (the
  // #788 block below lists its own exact paths) and no other backend file:
  //   eliseCompleteTheLook.ts   the fixed "style with my wardrobe" matcher.
  //   eliseAdvicePipeline.ts    routes it to the EXISTING Complete the Look
  //                             path; all existing gates still apply.
  //   eliseConfig.ts            the two default-OFF flags.
  //   eliseVtoReplacementIntent(.test).ts
  //                             closed-vocabulary replacement intent: prompt
  //                             block, tag extraction, strict validation.
  //   eliseStyleWithWardrobe.test.ts
  //                             envelope/anchor/gate regressions.
  'supabase/functions/stylechat-generate/eliseCompleteTheLook.ts',
  'supabase/functions/stylechat-generate/eliseAdvicePipeline.ts',
  'supabase/functions/stylechat-generate/eliseConfig.ts',
  'supabase/functions/stylechat-generate/eliseVtoReplacementIntent.ts',
  'supabase/functions/stylechat-generate/eliseVtoReplacementIntent.test.ts',
  'supabase/functions/stylechat-generate/eliseStyleWithWardrobe.test.ts',
  // VTO EVOLUTION 2.0 OUTFIT CONTRACT (owner directive 2026-12-09, Phase B;
  // PR #788; manifest rows in docs/vto-live-integration-manifest.md). Exact
  // paths only, nothing else under supabase/** opens:
  //   vtoOutfit.ts           validates/resolves a top+bottom outfit, each
  //                          garment through the EXISTING resolvers, into ONE
  //                          provider request. Default-OFF.
  //   vtoOutfit.test.ts      deterministic regressions; injected provider.
  //   vtoFeatureControl.ts   the nested default-OFF `outfit` control in the
  //                          existing vto_generation row. No migration.
  'supabase/functions/vto-generate/vtoOutfit.ts',
  'supabase/functions/vto-generate/vtoOutfit.test.ts',
  'supabase/functions/vto-generate/vtoFeatureControl.ts',
  // Build 42, PR #804. Owner approved these two exact paths at 60f2bc95
  // on 2026-12-21 for bounded previews and validated handoff projections.
  'supabase/functions/vto-generate/vtoIntelligence.ts',
  'supabase/functions/vto-generate/vtoHandoffs.ts',
  // Build 42 final integration closeout (owner directive 2026-12-21, item 1):
  // one new regression test for the existing Elise outfit-offer projection
  // and its VTO eligibility contract. Exact test path only; no runtime file.
  'supabase/functions/stylechat-generate/eliseOutfitOffers.handler.test.ts',
  // B42-REM-01A financial integrity engineering (management directive
  // 2026-12-21). Exact paths only, pending protected-source review on the
  // draft PR; authorizes no hosted application, deployment, schedule or
  // provider contact. vtoHandler.ts, vtoReservation.ts and
  // vtoPaidBoundary.test.ts are already listed above.
  'supabase/migrations/20261221190000_vto_financial_release_guard.sql', // FIN-01; 20261123183230 untouched
  'supabase/migrations/20261221190500_vto_reconciliation_escalation.sql', // FIN-02
  'supabase/migrations/20261229180000_vto_reconciliation_interrupted_last_claim.sql', // FIN-02 interrupted last claim
  'supabase/functions/vto-generate/vtoReconciler.ts', // FIN-02
  'supabase/functions/vto-generate/vtoReconciler.test.ts', // FIN-02
  'supabase/functions/vto-generate/fin03SettledByRecovery.test.ts', // FIN-03
  // FIN-02 activation entrypoint (Build 42 management course correction).
  'supabase/functions/vto-reconcile/index.ts',
  'supabase/functions/vto-reconcile/handler.ts',
  'supabase/functions/vto-reconcile/handler.test.ts',
  'supabase/functions/vto-reconcile/config.toml',
]);

// ── The manifest parses, and every row carries its justification ────────────

test('manifest: the authorized-path table parses with no missing justification', () => {
  const { patterns, problems } = guard.parseAuthorizedPatterns(manifest);
  assert.deepEqual(problems, [], 'every row needs a path, a reason and an authority');
  assert.ok(patterns.length >= 10, 'the boundary is declared, not empty');
});

test('manifest: a row with no reason or no authority is REFUSED', () => {
  // The control is that a path cannot be authorized by being appended to a
  // list -- it has to acquire a justification.
  const noReason = [
    '| AUTHORIZED PATH | WHY MUTATION IS REQUIRED | SOURCE AUTHORITY |',
    '| --- | --- | --- |',
    '| `services/vto/**` |  | Amendment §4 |',
  ].join('\n');
  assert.ok(guard.parseAuthorizedPatterns(noReason).problems.length > 0);

  const noAuthority = [
    '| AUTHORIZED PATH | WHY MUTATION IS REQUIRED | SOURCE AUTHORITY |',
    '| --- | --- | --- |',
    '| `services/vto/**` | because I said so |  |',
  ].join('\n');
  assert.ok(guard.parseAuthorizedPatterns(noAuthority).problems.length > 0);
});

test('manifest: a malformed path cell is reported rather than silently skipped', () => {
  const malformed = [
    '| AUTHORIZED PATH | WHY MUTATION IS REQUIRED | SOURCE AUTHORITY |',
    '| --- | --- | --- |',
    '| services/vto/** | no backticks | Amendment §4 |',
  ].join('\n');
  const { patterns, problems } = guard.parseAuthorizedPatterns(malformed);
  assert.equal(patterns.length, 0);
  assert.ok(problems.some((p) => p.includes('backtick')));
});

// ── The matcher ─────────────────────────────────────────────────────────────

test('matcher: `**` covers a subtree, a bare path is exact', () => {
  assert.equal(guard.matchesPattern('services/vto/vtoLiveCapability.ts', 'services/vto/**'), true);
  assert.equal(guard.matchesPattern('services/vto/nested/deep.ts', 'services/vto/**'), true);
  assert.equal(guard.matchesPattern('services/kplus/kplusClient.ts', 'services/vto/**'), false);

  assert.equal(guard.matchesPattern('types/vto.ts', 'types/vto.ts'), true);
  assert.equal(guard.matchesPattern('types/vtoLive.ts', 'types/vto.ts'), false);

  assert.equal(guard.matchesPattern('hooks/useVirtualTryOn.ts', 'hooks/useVirtualTryOn*'), true);
  assert.equal(guard.matchesPattern('hooks/useCloset.js', 'hooks/useVirtualTryOn*'), false);
});

// ── The guard REFUSES the protected subsystems ─────────────────────────────

test('guard: the protected boundaries are rejected by the real manifest', () => {
  const { patterns } = guard.parseAuthorizedPatterns(manifest);
  // Amendment §5: these remain mechanically protected. If any of them ever
  // matched, this lane's scope claim would be false.
  const protectedPaths = [
    'supabase/functions/vto-generate/index.ts',
    'supabase/migrations/20260830174616_vto_feature_control.sql',
    'components/ProductShelf.tsx',
    'components/scan-results/types.ts',
    'services/commerceDestination.ts',
    'hooks/useCloset.js',
    'hooks/usePrivateDressingRoom.ts',
    'hooks/useKPlusEntitlement.ts',
    'services/kplus/kplusEntitlementStore.ts',
    'app/index.js',
    'server.js',
    'eas.json',
    '.github/workflows/security-code.yml',
    '.github/workflows/staging-controlled-deploy.yml',
    'scripts/deploy-edge-functions.js',
    'android/app/build.gradle',
    'app.json',
  ];
  const { unauthorized } = guard.classifyChangedPaths(protectedPaths, patterns);
  assert.deepEqual(
    unauthorized.sort(),
    [...protectedPaths].sort(),
    'every protected path must be refused by the boundary',
  );
});

test('guard: the paths this lane legitimately touches are accepted', () => {
  const { patterns } = guard.parseAuthorizedPatterns(manifest);
  const lanePaths = [
    'types/vtoLive.ts',
    'types/vto.ts',
    'services/vto/vtoLiveCapability.ts',
    'services/vto/liveVtoNativeModule.ts',
    'hooks/useVirtualTryOn.ts',
    'hooks/useVtoAvailability.ts',
    'hooks/useVtoLiveSession.ts',
    'components/vto/VirtualTryOnSheet.tsx',
    'components/vto/VtoLivePanel.tsx',
    'constants/featureFlags.ts',
    'docs/vto-live-integration-manifest.md',
    'docs/vto-integration-defect-ledger.md',
    'scripts/check-vto-live-integration-scope.js',
    '__tests__/vtoLiveCapabilityRouter.test.js',
    '__tests__/vtoPrivacyAndWiring.test.js',
    'supabase/functions/vto-generate/providers/remoteGarmentIntegrity.ts',
    'supabase/functions/vto-generate/providers/remoteGarmentIntegrity.test.ts',
    'supabase/functions/vto-generate/providers/remoteGarmentHandler.test.ts',
    'supabase/functions/_shared/net/publicMediaFetch.ts',
    'supabase/functions/_shared/net/publicMediaFetch.test.ts',
    'qa/security/vto-media-dns-boundary.test.ts',
  ];
  const { unauthorized } = guard.classifyChangedPaths(lanePaths, patterns);
  assert.deepEqual(unauthorized, []);
});

test('guard: authorization is per-path, not per-directory-of-the-repo', () => {
  const { patterns } = guard.parseAuthorizedPatterns(manifest);
  // `services/vto/**` must not accidentally authorize all of `services/`, and
  // `__tests__/vto*` must not authorize every test in the repo.
  const { unauthorized } = guard.classifyChangedPaths(
    ['services/haptics.js', 'services/supabaseClient.js', '__tests__/closetCloudSync.test.js',
      'supabase/functions/vto-generate/providers/unreviewedRemoteMedia.ts',
      'supabase/functions/_shared/net/unreviewedPublicFetch.ts'],
    patterns,
  );
  assert.equal(unauthorized.length, 5, 'C010/C011 exact paths must not authorize unrelated provider/shared helpers');
});

// ── The live diff, on a lane that has DECLARED itself a VTO lane ───────────
//
// Everything above is a policy control about the manifest and the matcher: it
// is true of this repository on every branch, so it runs on every branch. The
// two checks below are different in kind -- they judge one branch's actual
// diff against the VTO integration base authority, which is only a meaningful
// question on a lane derived from, and answerable to, that base.
//
// They used to be run the same way regardless, because the base ref was
// DISCOVERED (first of three candidates that resolved) rather than declared.
// Every branch in this repository contains the VTO integration commit, so
// every branch was judged against the VTO manifest and every non-VTO branch
// failed for its own unrelated work. The discovery list is gone; lane
// membership is now an explicit signal that the VTO workflow declares. See
// scripts/check-vto-live-integration-scope.js and
// __tests__/vtoScopeGuardEnforcementMode.test.js, which proves the signal
// cannot silently degrade to a skip.

/**
 * Shared by both live checks: either the changed paths to judge, or an
 * explicit reason this lane is not judged. Never "the base didn't resolve, so
 * we're fine" -- resolveScopeMode returns FAIL for that on an enforcing lane,
 * and this asserts on it.
 */
// Owner approved only these 18 unchanged #802/#803 Git blobs for consolidation,
// plus ONE exactly-identified consolidated entrypoint recorded below (#805).
// Compare the candidate tree, never the mutable worktree or a directory prefix.
const consolidatedEvidence = new Map([
  ['supabase/functions/stylechat-generate/eliseCommerceTools.ts', 'a8dab19846f5a09ae80b10b3667d9e4ffba60370'], // #802
  ['supabase/functions/stylechat-generate/eliseOutfitCommerceRanking.ts', '116f160e303dbe04b9a2ff181dc83b450fccc920'], // #802
  ['supabase/functions/stylechat-generate/eliseOutfitComposition.ts', '00b2463825eee70f45802d5e163c220b184a8cd0'], // #802
  ['supabase/functions/stylechat-generate/eliseOutfitIntelligence.handler.test.ts', '36f51ad491fd1eb0839d0d1bb74a99779e3ce657'], // #802
  ['supabase/functions/stylechat-generate/eliseOutfitIntelligence.test.ts', '6ad236d6fb7fcba1fba126fd1382726146bb91ef'], // #802
  ['supabase/functions/stylechat-generate/eliseOutfitIntelligence.ts', '6a3e93abadf5e602d2765d3e5f7e7acbaaa5f56b'], // #802
  ['supabase/functions/stylechat-generate/eliseOutfitIntelligenceTypes.ts', '2164dcc9e9fac5c6174244737543d0530d7e5184'], // #802
  ['supabase/functions/stylechat-generate/eliseWardrobeInvestment.ts', 'a5afde9a39c2ccab1c7d157067cb30765b6c01ba'], // #802
  ['supabase/functions/scan-identify/attributeRankingV2.ts', 'a5f04f7308c6fcc44a94b8c4b80720cec970d1b2'], // #803
  ['supabase/functions/scan-identify/contextualIntelligenceV2.test.ts', '10dc7731a35989b5173a0d9a6722fe1635dea1a6'], // #803
  ['supabase/functions/scan-identify/contextualIntelligenceV2.ts', 'b83adabf53ee330fd761f95522cca1c5bcc5c4bd'], // #803
  ['supabase/functions/scan-identify/contextualIntelligenceV2.wiring.test.ts', '3b3c3c63f23086641bb769094ea5d48562cc3622'], // #803
  ['supabase/functions/scan-identify/contextualIntelligenceV2Config.ts', 'b91dacd09f35562296d7f42eae11d2994df00766'], // #803
  ['supabase/functions/scan-identify/discoveryIntentV2.ts', '64c836aefdf80ee9859c33c71c26faca049fc14e'], // #803
  ['supabase/functions/scan-identify/fashionAttributesV2.ts', 'a23b6d552debace963ec44e39887afebc8475e5b'], // #803
  ['supabase/functions/scan-identify/index.ts', '5867fa13f88a742a17c5ce6c8529d5240f3e1958'], // #803
  ['supabase/functions/scan-identify/outfitContextV2.ts', '7af3909c2293491e1114c76eec756d0871632f81'], // #803
  ['supabase/functions/scan-identify/scanContextTokenV2.ts', '73220aa476680d50da89fd44dba89b22a066223d'], // #803
  // Management approval, 2026-12-21 (B42-INT-CLOSE-01): the 36 additive lines in the
  // Elise entrypoint implementing the capability-gated outfit-to-VTO review projection.
  // Identity: #802 blob 631677491949125728295517de58e2ad8fe89125 -> consolidated
  // blob b8fbf2fd8958965298324e046798727eb21f6776 (+36/-0, added by commit f34f51e5;
  // present at consolidated backend commit 81cfb50edbe7f8f94d211f6a2c0a0c3faaa3cb4e). It does
  // NOT extend to any further edit, new generation authority, entitlement change,
  // automatic provider dispatch, financial reservation change or hosted activation.
  ['supabase/functions/stylechat-generate/index.ts', 'b8fbf2fd8958965298324e046798727eb21f6776'], // #805
]);
function matchesConsolidatedBlob(file) {
  const blob = consolidatedEvidence.get(file);
  return !!blob && require('node:child_process').execFileSync('git', ['rev-parse', 'HEAD:' + file],
    { encoding: 'utf8' }).trim() === blob;
}

function changedPathsForThisLane(t) {
  const mode = guard.resolveScopeMode();

  if (mode.decision === 'SKIP') {
    t.skip(`NOT APPLICABLE — ${mode.reason}`);
    return null;
  }

  assert.notEqual(
    mode.decision,
    'FAIL',
    `VTO scope enforcement is declared but cannot be carried out: ${mode.reason}`,
  );

  return guard.diffChangedPaths(mode.baseRef);
}

test('guard: this branch\'s actual VTO-owned diff stays inside the boundary', (t) => {
  const changed = changedPathsForThisLane(t);
  if (changed === null) return;

  // The VTO-OWNED SUBSET, exactly as the guard script judges it. This
  // assertion is the same question the CLI answers, so it has to be asked the
  // same way -- when it classified the WHOLE diff instead, the workflow's two
  // enforcement steps disagreed with each other on an integration branch: the
  // CLI passed and this test refused the research labs it had just, correctly,
  // declined to judge.
  const { vtoOwned } = guard.partitionByVtoOwnership(changed);
  const { patterns } = guard.parseAuthorizedPatterns(manifest);
  const { unauthorized } = guard.classifyChangedPaths(vtoOwned, patterns);
  assert.deepEqual(
    unauthorized,
    [],
    'this lane touched a VTO path the manifest does not authorize',
  );
});

test('guard: generative backend stays read-only outside exact owner-approved paths', (t) => {
  const changed = changedPathsForThisLane(t);
  if (changed === null) return;

  const forbiddenBackendTouches = changed.filter(
    (file) =>
      (file.startsWith('supabase/') && !BUILD35_AUTHORIZED_BACKEND_PATHS.has(file) && !matchesConsolidatedBlob(file)) ||
      file === 'app.json',
  );
  assert.deepEqual(
    forbiddenBackendTouches,
    [],
    'only the exact owner-approved backend paths may change; all other supabase/** and app.json remain read-only',
  );

  if (changed.includes('eas.json')) {
    const eas = JSON.parse(fs.readFileSync(path.join(ROOT, 'eas.json'), 'utf8'));
    const productionEnv = eas.build?.production?.env ?? {};
    const certification = eas.build?.['production-certification'];
    assert.ok(certification, 'an eas.json VTO activation must use the governed production-certification profile');
    assert.equal(
      certification.env?.EXPO_PUBLIC_VTO_UI_ENABLED,
      'true',
      'production-certification may expose the governed VTO UI for controlled live testing',
    );
    assert.equal(
      productionEnv.EXPO_PUBLIC_VTO_UI_ENABLED,
      undefined,
      'ordinary production must remain dark during certification activation',
    );
  }
});

test('guard: the research workspace is not a dependency of the app', () => {
  // PRs #291 and #295 are evidence authorities. Their package tree must not
  // reach the production bundle, and nothing in the app may import it.
  //
  // Scanned as CODE, not as text. This codebase documents what it deliberately
  // does NOT do, so a naive search finds the very words a comment exists to
  // disclaim -- types/vtoLive.ts names the research workspace precisely to say
  // it is not a dependency -- and reports the discipline as a violation of
  // itself. The house convention (vtoPrivacyAndWiring.test.js) is to strip
  // comments first, and then look for a real import or require.
  const stripComments = (source) =>
    source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/.*$/gm, '$1');
  const IMPORTS_RESEARCH = /(?:from|require\()\s*['"][^'"]*kscan-live-vto[^'"]*['"]/;

  const appDirs = ['components', 'hooks', 'services', 'types', 'constants', 'app'];
  const offenders = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) {
        if (IMPORTS_RESEARCH.test(stripComments(fs.readFileSync(full, 'utf8')))) {
          offenders.push(path.relative(ROOT, full));
        }
      }
    }
  };
  for (const dir of appDirs) {
    const full = path.join(ROOT, dir);
    if (fs.existsSync(full)) walk(full);
  }
  assert.deepEqual(offenders, [], 'no app module may import the research workspace');

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
  for (const name of Object.keys(allDeps)) {
    assert.ok(!name.startsWith('@kscan-live-vto/'), `${name} must not be an app dependency`);
  }

  // The detector is proven to detect. A comment-stripping absence check that
  // strips too eagerly would pass over a real import and report nothing --
  // which is indistinguishable from success.
  assert.ok(
    IMPORTS_RESEARCH.test(
      stripComments("import { BodyFrame } from '@kscan-live-vto/contract';"),
    ),
    'the detector must catch a real research import',
  );
  assert.ok(
    !IMPORTS_RESEARCH.test(stripComments('// kscan-live-vto/ is not a dependency of this app')),
    'the detector must not fire on prose that says so',
  );
});
