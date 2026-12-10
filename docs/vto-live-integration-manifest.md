# Live VTO — P3-C Integration Manifest

The authoritative record of what this lane is allowed to touch, what it
actually touched, and why. `scripts/check-vto-live-integration-scope.js`
parses the **Authorized mutation boundary** table below and fails if the
branch's diff reaches outside it, so this document is a control rather than a
description.

---

## Build 35 completion authority (2026-10-16)

The owner explicitly authorized completing native Live capability, garment authoring,
customer UI, direct Scanner/commerce and K+ boundaries, Live-only source/operator
activation, native/integration tests, commits, PRs and governed merges. The historical
P3-C launch restrictions below describe the original lane; this completion authority
permits Live ON in the approved Build 35 profiles and a guarded nested Live operator
change after source readiness. It does not permit an EAS build, submission, unrelated
feature work, Photo provider change or backend authority mutation.

Completion base: integration/build35-v1-convergence at
1e5918852c948759d2dbdd954daea0b44b475d1f. Backend read-only authority:
rebuild/backend-authority-v2 at 54e9c27d9e39df99b167126382fe8ed9f5f01edb.
Branch: build35/live-vto-completion-20261016. PR #626 records exact-head CI and merge
state; docs/build35/vto/BUILD35_LIVE_VTO_COMPLETION_HANDOFF.md records the final evidence.

## Base authority

```
INTEGRATION_BRANCH:  integration/backend-kplus-complimentary-staging-v1
INTEGRATION_SHA:     f2ef091aae0f270a8b966dc03d7c18198070b42f
MASTER_SHA:          688dc35e5bc19bed603eea9835d3f8f12afba3be
PR291_SHA:           769db5002dff9dbc58eade514bd613488efb1a71   (research/evidence authority — NOT modified)
PR295_SHA:           266ab1a8538ed73b91a50e58f7089ae41b784c2b   (research/evidence authority — NOT modified)
```

`integration/backend-kplus-complimentary-staging-v1` carries the full VTO
client. It has advanced since PR #295 recorded it at `f5ff48c8`; this lane is
based on its current tip, not on that older SHA.

**Production enablement: NO.** **Production/staging deployment: NO.**
**Generative backend mutation: NO.**

---

## Authorized mutation boundary

Every row needs a path, a reason, and a source authority. The guard refuses a
row missing any of the three, so a path cannot become authorized by being
added to a list without a justification.

| AUTHORIZED PATH | WHY MUTATION IS REQUIRED | SOURCE AUTHORITY |
| --- | --- | --- |
| `supabase/functions/_shared/net/publicMediaFetch.ts` | C011 validates DNS answers at socket lookup and pins those vetted addresses while preserving HTTPS Host/SNI/certificate checks, manual redirects, streaming and abort. No shared lexical URL-policy rewrite or retailer preference. Exact transport helper only. | Build35 hostile-audit owner P0-P3 repair authorization; confirmed C011/P3 controlled loopback contact before patch; separate from merged C010/659 |
| `supabase/functions/_shared/net/publicMediaFetch.test.ts` | Deterministic resolver/address/rebinding, HTTP response and refusal regressions for C011; no network permission or paid calls. Exact test only. | Same owner-authorized C011 repair |
| `qa/security/vto-media-dns-boundary.test.ts` | Explicitly invoked controlled-loopback default-transport/proxy regression; strict network grants and synthetic data. It is not a silent PASS in the offline suite or a Production probe. | Same owner-authorized C011 repair; run command and raw evidence in release checkpoint |
| `supabase/functions/vto-generate/providers/remoteGarmentIntegrity.ts` | Reject empty, MIME-lying and structurally truncated remote garment media before the paid multipart boundary; no URL, API, provider or quota-policy change. Exact helper only. | Build35 hostile-audit P0-P3 repair authorization, confirmed B35-C-010/P3; actual adapter and handler reproductions retained in release evidence; PR659 |
| `supabase/functions/vto-generate/providers/remoteGarmentIntegrity.test.ts` | Actual-adapter malformed/valid media and supported-container regressions for C010; no real provider requests. Exact test only. | Same owner-authorized C010 repair and PR659 |
| `supabase/functions/vto-generate/providers/remoteGarmentHandler.test.ts` | Real handler plus real adapter proves invalid media submits zero requests and releases its attempt; external effects injected. Exact test only. | Same owner-authorized C010 repair and PR659 |
| `supabase/functions/vto-generate/vtoReservation.ts` | Promote the existing attempt-scoped reservation/task/settlement contract with its already-applied migration; key-only settlement can target the wrong attempt after lease rollover. Source promotion only, no new payment/provider behavior or deployment. | Build 35 full convergence campaign, canonical backend 3efcb6cb; original 34de6e0d VTO-003/004 |
| `supabase/functions/vto-generate/vtoResultValidation.ts` | Promote canonical JPEG/PNG/WebP structural and bounded-dimension verification so invalid provider bytes cannot become a successful result. No provider selection or remote configuration change. | Build 35 full convergence campaign, canonical backend 3efcb6cb; original 58ff6dc0 VTO-005 |
| `supabase/functions/vto-generate/vtoResultValidation.test.ts` | Preserve canonical malformed/truncated image and dimension regression coverage for the validation source above, without weakening assertions. | Build 35 full convergence campaign, canonical backend 3efcb6cb; original 58ff6dc0 VTO-005 |
| `supabase/functions/vto-generate/vtoHandler.test.ts` | Promote canonical handler regressions together with attempt-scoped settlement and validated result bytes; tests must express the actual promoted authority. | Build 35 full convergence campaign, canonical backend 3efcb6cb |
| `app/try-on-studio.tsx` | Mount the approved real Live pilot product only inside the existing Live/K+ offer; reuse TryItOnEntry and its session. | Owner Build 35 Live completion sprint, Parts B/C, 2026-10-16 |
| `docs/build35/vto/**` | Completion handoff, approved product provenance, device certification and Live-only rollback. | Owner Build 35 Live completion sprint, Part H |
| `types/vtoLive.ts` | The promoted Live contract has to live somewhere the app can import; the research workspace is deliberately not an app dependency. | P3-C §29 (contract promotion), amendment §20 |
| `types/vto.ts` | One additive union member (`VtoPersonInputSource`) so a clean Live capture can enter the existing generative contract without a parallel type. | P3-C §21, amendment §9 (additive extension) |
| `services/vto/**` | The capability router, native adapter, Live garment rule, camera-permission read, harness, session reducer and Photoreal bridge are all VTO services. | Amendment §4 (authorized VTO mutation boundary) |
| `hooks/useVirtualTryOn*` | One additive action (`adoptPerson`) so the Live handoff reuses the existing store entry point instead of opening a second generative path. | Amendment §4, §9 |
| `hooks/useVtoAvailability*` | Additively surfaces the Live half of the remote row it already reads, so the router does not issue a second config query. | Amendment §4, §9 |
| `hooks/useVtoLive*` | React bindings for the router and the Live session. | Amendment §4 |
| `components/vto/**` | The existing Try It On entry and sheet gain a second MODE; the three new components are the Live surface, its selector, and its failure boundary. | P3-C §10, §11, §19, §20; amendment §4 |
| `constants/featureFlags.ts` | The separate default-OFF Live gate, the native module name, and the dev-harness lock. Narrowly scoped app configuration directly required by the integration. | P3-C §6; amendment §4 (default-OFF feature value) |
| `docs/vto-live-integration-manifest.md` | This file. | Amendment §7, §30 |
| `docs/vto-integration-defect-ledger.md` | The required defect ledger. | Amendment §26 |
| `docs/vto-elise-device-validation-runbook.md` | The exact physical-device checks still owed for the VTO and Elise lanes (ELISE-010/011, the customer journeys, Live camera on an internal build only, binary impact). Documentation only; it enables nothing and records no result. | Owner continuation brief of 2026-10-16, objective 5 (prepare device-validation instructions) |
| `docs/vto-hostile-audit-ledger.md` | The full-program hostile audit's own defect ledger (P0-P3 repairs, P4-P10 findings, A-T state matrix, human/device holds). Declared here rather than granted by widening a pattern: the guard refused it, which is the guard working. | Hostile audit brief §41; amendment §26 |
| `docs/vto-discovery-integration-matrices.md` | The launch-contract negative test matrix and the Try-On Studio state matrix, written before the code they govern. Declared exactly rather than by widening `docs/vto-*`: the guard rejects any other new VTO doc. | Owner VTO discovery addendum and its clarifications (2026-10-16): enumerate the negative-test matrix and produce the Studio state matrix before writing code |
| `hooks/useVtoStudio.ts` | The Try-On Studio's one React binding: gathers the build flags, sign-in state, the shared remote row, the K+ answer, native Live capability and awareness history, and passes them to the pure model in `services/vto/vtoStudio.ts`. It cannot start a generation and imports nothing that could. Declared exactly rather than by widening `hooks/useVto*`. | Owner VTO discovery addendum and its clarifications (2026-10-16): permanent Home Try-On Studio, no new bottom-navigation tab |
| `modules/kscan-live-vto-native/**` | The native Live VTO runtime module (`KScanLiveVto`): Android CameraX camera source, MediaPipe pose perception, geometry/deformation/replay core and renderer; iOS AVFoundation camera, Swift core and renderer with SwiftPM host tests; the bundled on-device pose model; and conformance tooling. An isolated Expo local module with the same shape as `kscan-voice-native`. Registered only through autolinking; Live stays disabled by the build flag and the remote switch, and the JavaScript adapter still fails closed without a native capability. | Owner VTO campaign addendum (2026-10-16), section V3: selective port of the historical Live native prototype `feature/live-vto-native-working-prototype` (`b3b7e9f`; lineage n1 -> ios-native-catchup -> prototype) onto the Build 35 integration authority. Isolated branch; not for merge without owner review |
| `config/on-device-model-authority.json` | Byte-bound, fail-closed registry of on-device model assets (path and SHA-256 per model, wildcards forbidden, `kscan-pii-native` declared model-free). It exists because the approved Live architecture is offline on-device inference, which requires one bundled model (`pose_landmarker_lite.task`, Apache-2.0, 5,777,746 bytes), and a blanket "no model asset" rule cannot coexist with that. | Owner VTO campaign addendum (2026-10-16), section V3: selective port of the historical Live native prototype `feature/live-vto-native-working-prototype` (`b3b7e9f`; lineage n1 -> ios-native-catchup -> prototype) onto the Build 35 integration authority. Isolated branch; not for merge without owner review |
| `scripts/check-on-device-model-authority.js` | The auditor for the registry above; `mirrorExtractionContainment` now calls it instead of a blanket ban. | Owner VTO campaign addendum (2026-10-16), section V3: selective port of the historical Live native prototype `feature/live-vto-native-working-prototype` (`b3b7e9f`; lineage n1 -> ios-native-catchup -> prototype) onto the Build 35 integration authority. Isolated branch; not for merge without owner review |
| `__tests__/onDeviceModelAuthority.test.js` | The registry negative controls: an unlisted model, changed bytes, a wildcard approval and a model-free-module violation each fail. | Owner VTO campaign addendum (2026-10-16), section V3: selective port of the historical Live native prototype `feature/live-vto-native-working-prototype` (`b3b7e9f`; lineage n1 -> ios-native-catchup -> prototype) onto the Build 35 integration authority. Isolated branch; not for merge without owner review |
| `docs/vto-live-bridge-contract.md` | The JavaScript/native `KScanLiveVto` bridge contract, including the privacy boundary (no frames, landmarks, masks or body geometry cross to JavaScript or the network). | Owner VTO campaign addendum (2026-10-16), section V3: selective port of the historical Live native prototype `feature/live-vto-native-working-prototype` (`b3b7e9f`; lineage n1 -> ios-native-catchup -> prototype) onto the Build 35 integration authority. Isolated branch; not for merge without owner review |
| `docs/vto-live-native-runtime-n1.md` | Overview of the native runtime N1 lane and its gates. | Owner VTO campaign addendum (2026-10-16), section V3: selective port of the historical Live native prototype `feature/live-vto-native-working-prototype` (`b3b7e9f`; lineage n1 -> ios-native-catchup -> prototype) onto the Build 35 integration authority. Isolated branch; not for merge without owner review |
| `docs/vto-live-native-n1-runtime-architecture.md` | Native runtime architecture. | Owner VTO campaign addendum (2026-10-16), section V3: selective port of the historical Live native prototype `feature/live-vto-native-working-prototype` (`b3b7e9f`; lineage n1 -> ios-native-catchup -> prototype) onto the Build 35 integration authority. Isolated branch; not for merge without owner review |
| `docs/vto-live-native-n1-camera.md` | Camera-live design and the recorded Android camera HOLD (`ETIMEDOUT -110`, Samsung SM-S936U). | Owner VTO campaign addendum (2026-10-16), section V3: selective port of the historical Live native prototype `feature/live-vto-native-working-prototype` (`b3b7e9f`; lineage n1 -> ios-native-catchup -> prototype) onto the Build 35 integration authority. Isolated branch; not for merge without owner review |
| `docs/vto-live-native-n1-perception.md` | On-device perception design and measurements. | Owner VTO campaign addendum (2026-10-16), section V3: selective port of the historical Live native prototype `feature/live-vto-native-working-prototype` (`b3b7e9f`; lineage n1 -> ios-native-catchup -> prototype) onto the Build 35 integration authority. Isolated branch; not for merge without owner review |
| `docs/vto-live-native-n1-conformance.md` | Geometry conformance against the reference oracle. | Owner VTO campaign addendum (2026-10-16), section V3: selective port of the historical Live native prototype `feature/live-vto-native-working-prototype` (`b3b7e9f`; lineage n1 -> ios-native-catchup -> prototype) onto the Build 35 integration authority. Isolated branch; not for merge without owner review |
| `docs/vto-live-native-n1-environment.md` | Build and test environment notes for the native lane. | Owner VTO campaign addendum (2026-10-16), section V3: selective port of the historical Live native prototype `feature/live-vto-native-working-prototype` (`b3b7e9f`; lineage n1 -> ios-native-catchup -> prototype) onto the Build 35 integration authority. Isolated branch; not for merge without owner review |
| `docs/vto-live-native-n1-defect-ledger.md` | The native lane defect ledger (N1-ENV-001..014), including the P0 renderer-never-painted finding. Historical evidence for its own source; not current-build certification. | Owner VTO campaign addendum (2026-10-16), section V3: selective port of the historical Live native prototype `feature/live-vto-native-working-prototype` (`b3b7e9f`; lineage n1 -> ios-native-catchup -> prototype) onto the Build 35 integration authority. Isolated branch; not for merge without owner review |
| `docs/vto-live-native-convergence-report.md` | The convergence report required by the addendum: provenance, what was ported and not, the evidence tiers on current source, the Android/iOS compatibility matrix, the decisions the branch forces on the owner, the remaining device-only blockers and the next-phase recommendation. | Owner VTO campaign addendum (2026-10-16), section V3: selective port of the historical Live native prototype `feature/live-vto-native-working-prototype` (`b3b7e9f`; lineage n1 -> ios-native-catchup -> prototype) onto the Build 35 integration authority. Isolated branch; not for merge without owner review |
| `scripts/check-vto-live-integration-scope.js` | The P3-C scope guard itself. | Amendment §7 |
| `__tests__/vto*` | VTO-specific tests, including the strengthened VTO-NC-010 dependency guard. | P3-C §30, §31; amendment §4 |
| `vto-phase4-pipeline/**` | Phase 4's garment-asset automation pipeline — an isolated, local/batch Node.js tool that turns a product source image into a `.ksgarment`-shaped asset or an explicit rejection. Not a runtime dependency of the app: nothing under `services/`, `components/`, `hooks/`, or `app/` imports from it, and it is not listed in the root `package.json`. | K Scan AI Live VTO Phase 4 brief §5, §27; `docs/vto-phase4-source-authority.md` |
| `docs/vto-phase4-*` | Phase 4's own source-authority, corpus-discovery, corpus-request, and defect-ledger documentation, required by the Phase 4 brief's own reporting sections. | Phase 4 brief §3, §7, §9, §50 |
| `fixtures/vto-phase4/**` | Generated `.ksgarment` asset bundles (manifest + texture + alpha), every one derived from a SYNTHETIC (procedurally drawn) or already-committed AUTHORIZED_FIXTURE source — never uncommitted real retailer imagery. | Phase 4 brief §27 (local/generated development artifacts storage location) |
| `evidence/vto-phase4-assets/**` | The batch-run report, Gate E economics report, and automated-correction log the Phase 4 brief requires as review evidence. | Phase 4 brief §27, §38, §45 |
| `evidence/vto-phase4-gate-e/**` | The Gate E (real catalog economics) certification evidence set the Gate E brief requires by exact path: `cohort-manifest.json`, `results.jsonl`, `summary.json`, plus the access-probe image-format census. Derived metadata only — content hashes, formats, dimensions, byte counts and host names. No source image bytes, no product titles, no store names: retailer-imagery rights are UNKNOWN, so nothing beyond the hash/diagnostic class permitted by the brief is retained. Declared as its own row rather than by widening `evidence/**`. | K Scan AI Live VTO Phase 4 Gate E brief §50 (required machine-readable evidence), §19-§20 (retention limits); `docs/vto-phase4-gate-e-rights.md` |
| `tsconfig.json` | One additive `exclude` entry (`vto-phase4-pipeline/**`), alongside the two that already exist for `supabase/functions/**` and `qa/**`, so the root TypeScript project does not try to compile Phase 4's isolated package against its own separate `node_modules`. | `docs/vto-phase4-defect-ledger.md` PHASE4-009 |
| `.github/workflows/vto-e2e.yml` | The VTO lane's own certification workflow, and now the single execution point where this boundary is enforced (job `scope-guard`, see "How the boundary is enforced" below). The guard refused this file when the enforcement wiring was added, which is the guard working — so it is declared here with a justification rather than let through. Declared as an EXACT path, never as `.github/workflows/**`: `security-code.yml`, `staging-controlled-deploy.yml` and every other workflow stay refused, and `__tests__/vtoLiveIntegrationScope.test.js` asserts that they do. | VTO scope-guard CI blocker repair §7 (wire the enforcement signal into the authoritative VTO workflow; do not make normal PR workflows declare themselves VTO lanes) |
| `scripts/vto-e2e/lib/dryrun.mjs` | VTO-CERT-012: the zero-spend certification control matrix's duplicate-suppression control was nondeterministic (it raced two HTTP requests against a fixture that releases its own reservation), so it could fail a correct implementation and pass a broken one. Repaired to seed the reservation through the governed reserve RPC and prove it in_flight before one real request. Declared as an exact path rather than by widening to `scripts/vto-e2e/**`: the guard refused it, which is the guard working. | Owner-authorized narrow Control 12 repair; live evidence staging-dryrun run `vto-dryrun-20260904T191038Z-3a3db107` at authority `3c00804` (12/13 controls, 0 provider submits, 0 paid requests, 0 residual) |
| `app/_layout.tsx` | Final pre-build hostile audit P2 repair: install the previously unwired push-token refresh listener at the app root. This is an exact application path, not an `app/**` grant. | Owner-authorized final hostile audit repair `AUD-P2-R01` (2026-09-06) |
| `services/onboardingCompletion.ts` | Final pre-build hostile audit P1 repair: reject a legacy local boolean as proof of the current legal acknowledgment. This is an exact service path, not a `services/**` grant. | Owner-authorized final hostile audit repair `AUD-P1-R01` (2026-09-06) |
| `services/analytics/posthogClient.core.ts` | Final pre-build hostile audit P2 privacy repair: explicitly disable GeoIP at the sole PostHog SDK boundary. This is an exact service path, not an analytics-directory grant. | Owner-authorized final hostile audit repair `AUD-P2-R02` (2026-09-06) |
| `services/analytics/posthogIdentitySync.ts` | Final pre-build hostile audit P1 privacy repair: reset any restored anonymous SDK identity before synchronizing. This is an exact service path, not an analytics-directory grant. | Owner-authorized final hostile audit repair `AUD-P1-R02` (2026-09-06) |
| `scripts/check-dependency-reachability.js` | Final pre-build hostile audit P3 repair: make the bounded dependency gate invoke npm through Node on Windows. This is an exact script path, not a `scripts/**` grant. | Owner-authorized final hostile audit repair `AUD-P3-R01` (2026-09-06) |
| `__tests__/dependencyReachabilityGate.test.js` | Regression proof for exact repair `AUD-P3-R01`; does not authorize non-VTO tests generally. | Owner-authorized final hostile audit repair `AUD-P3-R01` (2026-09-06) |
| `__tests__/notificationsClosureConvergence.test.js` | Regression proof for exact repair `AUD-P2-R01`; does not authorize non-VTO tests generally. | Owner-authorized final hostile audit repair `AUD-P2-R01` (2026-09-06) |
| `__tests__/onboardingCompletion.test.js` | Regression proof for exact repair `AUD-P1-R01`; does not authorize non-VTO tests generally. | Owner-authorized final hostile audit repair `AUD-P1-R01` (2026-09-06) |
| `__tests__/posthogAnalyticsGovernance.test.js` | Regression proof for exact repair `AUD-P2-R02`; does not authorize non-VTO tests generally. | Owner-authorized final hostile audit repair `AUD-P2-R02` (2026-09-06) |
| `__tests__/posthogIdentitySync.test.js` | Regression proof for exact repair `AUD-P1-R02`; does not authorize non-VTO tests generally. | Owner-authorized final hostile audit repair `AUD-P1-R02` (2026-09-06) |
| `docs/audits/final-prebuild-hostile-audit.md` | The owner-required final hostile-audit ledger and P0-P3 repair record. Declared exactly rather than by widening `docs/audits/**`. | Final hostile audit brief (mandatory P4-P10 ledger; 2026-09-06) |
| `docs/audits/evidence/android-onboarding-account-form.png` | Sanitized Android emulator evidence supporting the exact final hostile-audit ledger; no credentials or user data. Declared exactly rather than by widening an evidence directory. | Final hostile audit brief (Android runtime evidence; 2026-09-06) |
| `services/privacyImageUpload.ts` | `RP-107` (C1/C2): the shared sanitizer's `maxDimension` bounded only the WIDTH, so a VTO person photo was submitted far over the bound on its long edge and a small photo was upscaled. The defect is in this file — it cannot be repaired from inside `services/vto/**`. The change is additive and opt-in: `boundedResizeActions()` engages the true longest-edge bound only when a caller supplies the source dimensions (VTO does; Scanner and Elise do not), so every non-VTO caller keeps byte-identical behaviour in a frozen build. This is an exact service path, not a `services/**` grant. | Owner-authorized Build 34 repair `RP-107` (2026-09-06), Lane C §2-§3 |
| `scripts/vto-e2e/run.mjs` | `RP-106`: `--mode=contract` could not run on Windows — it located its own test files with a file URL's `.pathname`, which is `/C:/...` there, so all three failed to LOAD and the mode reported `pass: 0, fail: 3`. A certification harness that cannot run on the platform the repair is performed on cannot certify the repair. Repaired with `fileURLToPath`; Linux CI behaviour is unchanged. Declared as an exact path rather than by widening to `scripts/vto-e2e/**`, exactly as `lib/dryrun.mjs` above was — the guard refused it, which is the guard working. | Owner-authorized Build 34 repair `RP-106` (2026-09-06), Lane D §15; contract mode 86/86 after repair |
| `config/migration-authority-manifest.json` | `RP-106` / `VTO-MIG-001`: the staging environment declared `20260902150000` `GENUINELY_UNAPPLIED` on evidence captured 2026-09-03. By 2026-09-07 that was false — the ledger carried the version and `release_vto_generation` existed with a byte-identical body. A governance manifest asserting a false fact about staging is worse than one asserting nothing, so the entry moves to `appliedSinceReconciliation` with the certification evidence. Descriptive correction only: no gate consumes `genuinelyUnapplied` for a blocking decision. | Owner-authorized Build 34 repair `RP-106` (2026-09-06), Lane D §11, §18 |
| `__tests__/staging/stagingMigrationReconciliation.test.js` | Regression proof for the `RP-106` manifest correction above — it pinned the now-false `GENUINELY_UNAPPLIED` shape by name and count. Updated to pin the corrected shape while keeping the structural invariant it exists for (nothing declared both unapplied and reconciled; every declared version still on disk). Does not authorize non-VTO tests generally. | Owner-authorized Build 34 repair `RP-106` (2026-09-06), Lane D §18 |
| `docs/audits/rp106-vto-attempt-release-promotion.md` | The production promotion record `RP-106` §23 requires: what was certified on staging, the evidence, and the explicit statement that production remains frozen during Apple review. Declared exactly rather than by widening `docs/audits/**`. | Owner-authorized Build 34 repair `RP-106` (2026-09-06), Lane D §23 |
| `supabase/functions/vto-generate/vtoEntitlement.ts` | Build 35 removes VTO's direct legacy-table fallback so this server boundary delegates exclusively to the canonical K+ predicate while preserving ACTIVE, DENIED, and UNKNOWN. Exact resolver path only. | Owner-authorized Build 35 VTO canonical-entitlement fallback repair §2-§7 (2026-10-01) |
| `supabase/functions/vto-generate/vtoGuards.test.ts` | Backend regression coverage for canonical grant families, lifecycle denials, malformed/unavailable authority, authenticated-actor binding, cross-actor isolation, and fresh recovery. Exact test path only. | Owner-authorized Build 35 VTO canonical-entitlement fallback repair §8 (2026-10-01) |
| `supabase/functions/vto-generate/vtoPaidBoundary.test.ts` | Narrow paid-boundary regression coverage proving the canonical RPC is the sole entitlement authority and failures remain UNKNOWN rather than free or upgrade-denied. Exact test path only. | Owner-authorized Build 35 VTO canonical-entitlement fallback repair §8 (2026-10-01) |
| `supabase/functions/vto-generate/vtoContract.ts` | Build 35 post-Kimi VTO result-loop repair: preserve the server-owned failure contract while adding bounded provider-busy / quota / request-in-flight distinctions and retry guidance consumed by the existing client state machine. Exact path only; no provider or entitlement authority moves to the client. | Owner-authorized Build 35 VTO post-Kimi integration audit §13, §17, §22 (2026-10-04) |
| `supabase/functions/vto-generate/vtoHandler.ts` | Build 35 post-Kimi VTO result-loop repair: map quota exhaustion, duplicate in-flight requests, and provider throttling at the server boundary, including bounded `Retry-After` semantics. Exact path only. | Owner-authorized Build 35 VTO post-Kimi integration audit §3, §13, §17 (2026-10-04) |
| `supabase/functions/vto-generate/vtoOwnedGarment.ts` | Build 35 pre-RC integration blocker B35-R010: add the authenticated canonical owned-Closet garment resolver, actor ownership recheck, ready-media validation, fixed private bucket/path resolution, short-lived signing, and stable media identity required for the Closet → VTO seam. Exact runtime path only; caller-supplied storage URLs, category, and ownership remain untrusted. | Owner-authorized Build 35 R&D integration/system-health pass, blocker B35-R010 (2026-10-05); tested implementation commit `bff2358727a9f956ede55cead50af15a0824baf3` |
| `supabase/functions/vto-generate/vtoOwnedGarment.test.ts` | Backend regression coverage for B35-R010: canonical owned-item lookup, foreign/deleted/missing-media denials, private-media signing, category enforcement, source identity, quota/provider suppression on denial, and duplicate/retry behavior. Exact test path only. | Owner-authorized Build 35 R&D integration/system-health pass, blocker B35-R010 (2026-10-05); tested implementation commit `bff2358727a9f956ede55cead50af15a0824baf3` |
| `supabase/functions/vto-generate/providers/aiLabToolsProvider.ts` | Build 35 post-Kimi VTO result-loop repair: preserve the provider-selected server architecture while translating provider throttling into the bounded VTO failure contract. No provider selection or credential enters the client. | Owner-authorized Build 35 VTO post-Kimi integration audit §3, §13, §17 (2026-10-04) |
| `supabase/functions/scan-identify/phase2b4CrossPath.test.ts` | Build 35 post-Kimi offer-code integration must register `kplus-offer-redeem` in the repository-wide privileged-backend inventory. This is an exact governance-test mutation only; no scan-identification runtime source is authorized. | Owner-authorized Build 35 VTO post-Kimi integration audit §4-§10, §16 (2026-10-04) |
| `docs/vto-customer-activation-discovery.md` | Build 35 VTO customer activation record: the eligibility source, K+ seam, consent routing, Home/cue lifecycles, awareness-state scope, telemetry attribution and the #455/#457 convergence notes the activation brief requires. Declared as an exact path rather than by widening `docs/vto-*`. | Owner-authorized Build 35 VTO Customer Activation & Discovery V2 brief §30 (2026-10-04) |
| `hooks/useVtoAwareness.ts` | Build 35 VTO customer activation: the React bindings that gather the discovery model's inputs (build flag, remote row, canonical K+ summary, running try-on session, K+ commerce state) for the Home introduction and the first-use cue. It decides nothing itself and imports nothing that can choose a photo, reach a camera, or call the try-on client; it is enrolled in the VTO-NC-010 import allowlist. Declared as an exact path rather than by widening to `hooks/useVto*`: the guard refused it, which is the guard working. | Owner-authorized Build 35 VTO Customer Activation & Discovery V2 brief §11 (shared discovery model), §13 (customer surfaces) (2026-10-04) |
| `hooks/useVtoSessionStatus.ts` | N-09: adds the read-only `useVtoActorBoundaryEpoch` binding next to the existing read-only session-status hook, so an open try-on launch host can close its sheet when the actor changes (the store already cleared the photo and result at that boundary; the sheet is component state and would otherwise keep showing the previous actor's garment). A subscription and nothing else: no effects, no writes, no authority over a request. Declared as an exact path rather than by widening to `hooks/useVto*`. | Owner-approved launcher identity pin (#611) and its N-09 actor-transition negative control; the Build 35 actor-boundary rule (`resetActorScopedRuntimeState`) |
| `hooks/useVtoOutfit.ts` | VTO 2.0 outfit selection in the EXISTING sheet: reads the customer's own lower-slot Closet pieces through the existing actor-scoped loader and owned launch resolver (read-only, exactly as `app/closet/try-on.tsx`), holds the one optional bottom garment, and lands a finished look in the in-memory Studio session by observing the request store. It never starts a generation (asserted by test) and is inert unless the build flag AND the remote `outfit` row are both on. Enrolled in the VTO-NC-010 import allowlist. Declared exactly rather than by widening `hooks/useVto*`. | Owner directive "VTO Evolution 2.0 — Outfit Intelligence and Virtual Dressing" Phase B/C (2026-12-09); PR #789; backend contract PR #788 |
| `hooks/useVtoOutfitGates.ts` | The two outfit gates (build flag `EXPO_PUBLIC_VTO_OUTFIT_ENABLED`, set in no EAS profile, and the remote nested `outfit.enabled`) in their own module so the Try-On Studio can ask "is outfit on?" without loading Closet readers. Closed until the row is read; an unreadable row stays closed. Enrolled in the VTO-NC-010 import allowlist. Declared exactly. | Owner directive "VTO Evolution 2.0 — Outfit Intelligence and Virtual Dressing" Phase B/C (2026-12-09); PR #789; backend contract PR #788 |
| `hooks/useVtoLookSources.ts` | VTO 2.1 Outfit Transfer: lists the customer's own Closet items for every outfit slot through the SAME actor-scoped loader, projection and owned-launch resolver as `hooks/useVtoOutfit.ts` (read-only; scope re-validated after every await). An item is resolved into a launchable garment only when the customer picks it. Inert unless the Recreate panel is open, which itself requires the build flag, the remote `outfit` row and `outfit.experiences.outfitTransfer`. Enrolled in the VTO-NC-010 import allowlist. Declared exactly rather than by widening `hooks/useVto*`. | Owner directive "K SCAN AI — VTO 2.0 / 2.1 Functional Integration and Completion" §6 (2026-12-09) |
| `docs/vto-evolution-2/outfit-transfer.md` | Lane record for the VTO 2.1 experiences (Outfit Transfer, Garment Replacement, Wardrobe Gap): piece statuses, privacy of the inspiration path, resolution order, whole-outfit transfer research (requirements only, no paid call) and the default-OFF `outfit.experiences` controls. Documentation only; holds no environment state. Declared exactly. | Owner directive "VTO Evolution 2.1 — Intelligent Outfit Transfer, Garment Replacement and Wardrobe Gap Visualization" Part B/G (2026-12-09) |
| `supabase/functions/vto-generate/vtoUserSuppliedGarment.ts` | Build 35 Elise contextual VTO: the `user_supplied_garment` source. A garment a customer gave Elise exists only on their device, so the server can neither resolve it by id nor fetch it; this module validates a bounded inline JPEG (MIME allowlist, data-URI shape, encoded and decoded ceilings, malformed/empty rejection, canonical encoding) and RECOMPUTES its content hash against the supplied fingerprint. It reads and writes no row and no Storage object, consumes no caller URL/id/user id, and is not an ownership claim. | Owner-authorized Build 35 Elise Contextual Virtual Try-On brief §9, §25, §26, §27 (2026-10-07) |
| `supabase/functions/vto-generate/vtoUserSuppliedGarment.test.ts` | Backend regression coverage for the source above and for its place in the orchestrator: authority order unchanged, origin as bounded metadata that neither grants nor refuses, hash mismatch / malformed / oversized refused before any reservation or provider, existing category authority and allowlist applied, content-identity reservation key, the larger body ceiling reserved to this source, and no payload or hash in any log line. | Owner-authorized Build 35 Elise Contextual Virtual Try-On brief §38 (P0-17, P0-18, P0-19, P0-20) (2026-10-07) |
| `supabase/functions/vto-generate/vtoEligibility.ts` | Build 35 Elise contextual VTO: one additive input (`inlineGarmentMedia`) that waives the https-URL rule when the orchestrator already holds a validated inline garment. Category canonicalization (`normalizeCategory`) and the supported-category allowlist are untouched and apply identically. No second taxonomy and no second eligibility system. | Owner-authorized Build 35 Elise Contextual Virtual Try-On brief §3C, §16, §27 (2026-10-07) |
| `supabase/functions/vto-generate/providers/mockProvider.ts` | Build 35 Elise contextual VTO: the mock accepts an inline garment in place of a URL, so it cannot quietly accept a request shape the real adapter must decode. No new scenario, provider or deployment permission. | Owner-authorized Build 35 Elise Contextual Virtual Try-On brief §10 (2026-10-07) |
| `supabase/functions/vto-generate/providers/mockProvider.test.ts` | Regression coverage for the mock change above. | Owner-authorized Build 35 Elise Contextual Virtual Try-On brief §10 (2026-10-07) |
| `supabase/functions/vto-generate/providers/aiLabToolsProvider.test.ts` | Regression coverage for the adapter's inline-garment route (`aiLabToolsProvider.ts`, already authorized above): the data URI is decoded straight into the existing `top_garment` multipart part, nothing is fetched for it, it is never a string field, and an undecodable one is refused before any network call and is non-billable. | Owner-authorized Build 35 Elise Contextual Virtual Try-On brief §10 (2026-10-07) |
| `docs/vto-elise-contextual-offer.md` | Build 35 Elise contextual VTO record: the authority map, the synced-block and device-local-binding schemas, the selection policy, the bounded prose guard and its stated limits, the consent wording change, the test and negative-control map, and what is deferred to device/provider certification. | Owner-authorized Build 35 Elise Contextual Virtual Try-On brief §21, §35, §43, §49 (2026-10-07) |
| `scripts/vto-e2e/lib/userGarment.mjs` | Staging runtime probe for the `user_supplied_garment` source: builds the request the app sends for a garment photo given to Elise (inline JPEG + recomputable fingerprint), loads the committed synthetic garment and refuses it unless it is byte-for-byte the file its record describes, and builds JPEG-shaped filler to exact sizes so the request-size ceilings can be probed to the character. Mirrors the contract bounds, pinned to `vtoContract.ts` by test. No network, no SQL. | Owner runtime ruling `BUILD35_ELISE_VTO_RUNTIME_RULING` §2 HARNESS EXTENSION=APPROVED (2026-10-07) |
| `scripts/vto-e2e/lib/userGarmentActor.mjs` | The probe's synthetic K+ actor: real signup and fresh password grant through the harness's existing governed helpers, its own email namespace, and its own step-by-step cleanup ledger. K+ is granted and revoked ONLY by calling the canonical authority (`grant_kplus_complimentary` / `revoke_kplus_grant`), as a time-boxed `promotional` grant under its own campaign id — the same shape the Premium Value lane's governed Staging actor uses; the module issues no INSERT, UPDATE or DELETE against any entitlement table (pinned by test) and does not contact RevenueCat. | Owner runtime ruling `BUILD35_ELISE_VTO_RUNTIME_RULING` §2 HARNESS EXTENSION=APPROVED (2026-10-07) |
| `scripts/vto-e2e/lib/userGarmentProbe.mjs` | The two probe modes. The dry run is zero-spend by construction: it refuses to send any request that could reach the provider, and proves K+, the garment bounds and recomputed hash, category canonicalization, origin-as-metadata and the exact request-size ceilings from the refusal each step returns. The certification sends EXACTLY ONE request that can reach the paid provider, with a hard in-code cap and no retry of any kind, and reads the feature control without ever changing it. | Owner runtime ruling `BUILD35_ELISE_VTO_RUNTIME_RULING` §2 HARNESS EXTENSION=APPROVED (2026-10-07) |
| `scripts/vto-e2e/lib/logAudit.mjs` | Read-only post-run audit of the Edge runtime logs for a run's window: reports COUNTS of anything that must never be logged (image payloads, data URIs, credentials, the garment fingerprint) and fails if the window does not contain the run, so "nothing found" cannot be vacuous. Separate from the paid run so it can be repeated at no cost. Never returns or prints a log line. | Owner runtime ruling `BUILD35_ELISE_VTO_RUNTIME_RULING` §2 HARNESS EXTENSION=APPROVED (2026-10-07) |
| `scripts/vto-e2e/lib/report-schema.mjs` | Adds the three `staging-user-garment-*` modes to the artifact schema and names the only two modes that may report provider spend at all (`PAID_MODES`), with a per-run cap of one. Existing modes and fields are unchanged. | Owner runtime ruling `BUILD35_ELISE_VTO_RUNTIME_RULING` §2 HARNESS EXTENSION=APPROVED (2026-10-07) |
| `scripts/vto-e2e/validate-report.mjs` | The zero-spend invariant now reads the paid-mode list from the schema instead of one hard-coded mode name, and a new single-dispatch cap rejects any artifact reporting more than one provider submit or paid request, in any mode. Strictly tighter for the existing modes: nothing previously rejected is now accepted. | Owner runtime ruling `BUILD35_ELISE_VTO_RUNTIME_RULING` §2 HARNESS EXTENSION=APPROVED (2026-10-07) |
| `scripts/vto-e2e/lib/workflow-guard.mjs` | The single-flight concurrency contract now covers the three new live-staging jobs by default (`LIVE_STAGING_JOBS`), so a user-garment run can never interleave with another certification run. No check was relaxed. | Owner runtime ruling `BUILD35_ELISE_VTO_RUNTIME_RULING` §2 HARNESS EXTENSION=APPROVED (2026-10-07) |
| `scripts/vto-e2e/fixtures/user-garment.jpg` | The committed synthetic garment the probe sends inline: a procedurally drawn long-sleeve top on a plain background with generated grain, sized like a real normalized upload. Not a photograph; no person, no brand, no customer data, no EXIF/XMP. | Owner runtime ruling `BUILD35_ELISE_VTO_RUNTIME_RULING` §2 HARNESS EXTENSION=APPROVED (2026-10-07) |
| `scripts/vto-e2e/fixtures/user-garment.fixture.json` | Record for the fixture above: generator, dimensions, byte length, SHA-256 of the bytes and the `sha256-normalized-v1` content fingerprint. The loader refuses the image unless it matches this record. | Owner runtime ruling `BUILD35_ELISE_VTO_RUNTIME_RULING` §2 HARNESS EXTENSION=APPROVED (2026-10-07) |

### Explicitly NOT authorized, and not touched

`supabase/functions/vto-generate/**` except the exact Build 35 paths authorized
above (all other files remain read only), the Commerce implementation, the
scan/identification runtime pipeline (the exact cross-path privilege inventory test above is governance-only), checkout, closet, packing,
Elise, analytics infrastructure except the two exact audit repair files above, unrelated hooks/services/components,
deployment workflows, release credentials, and staging/production backend
configuration. `eas.json` was **read and not modified** — the Live flag is
default-OFF by absence, which needs no profile entry.

**Build 35 Elise contextual VTO (2026-10-07).** That lane adds the exact
`vto-generate` rows above and otherwise stays inside the patterns this table
already authorizes (`services/vto/**`, `components/vto/**`, `types/vto.ts`,
`hooks/useVirtualTryOn*`, `hooks/useVtoAvailability*`, `__tests__/vto*`). Its
Elise-side files — `services/style-chat/eliseVtoOffer*.ts`,
`services/style-chat/eliseVtoUploadSource.ts`,
`components/style-chat/EliseVtoOffer.tsx` and the conversation hook, bubble and
screen it wires into — are not VTO-owned paths, so this boundary reports them
`NOT JUDGED` rather than approved; they answer to the Elise suites and to
`__tests__/vtoEliseContextualOffer.test.js`. `eas.json` was again read and not
modified, and Live VTO was not touched.

**Build 35 Elise contextual VTO, staging runtime probe (2026-10-07).** The
owner's runtime ruling approved a narrow extension of the existing staging
synthetic-auth/live-probe apparatus for the `user_supplied_garment` source. It
adds the exact `scripts/vto-e2e/**` rows above and three `workflow_dispatch`
jobs to the already-authorized `.github/workflows/vto-e2e.yml`
(`staging-user-garment-dryrun`, `staging-user-garment-certification`,
`staging-user-garment-log-audit`); `scripts/vto-e2e/run.mjs` gains the three
matching modes and a cleanup-by-tag path for the probe's own actor. Nothing in
`supabase/**` changes for it, no deployment workflow is modified (the Staging
deploy of the PR-head functions goes through the existing
`staging-controlled-deploy.yml`, unchanged), no entitlement table is written,
and the harness refuses any Production URL or project ref. Its controls are
`__tests__/vtoE2eUserGarmentProbe.test.js`, which contract mode now runs on
every push.

---

## How the boundary is enforced, and on which lanes

`scripts/check-vto-live-integration-scope.js` has two halves, and they bind
different things.

**The static half** — the manifest parser (every row needs a path, a reason
and a source authority), the matcher, the protected-path refusals, and the
research-workspace dependency check — is a policy control about this
repository. It is true on every branch, so it runs on every branch, inside
`Project checks` (`scripts/run-all-tests.js` →
`__tests__/vtoLiveIntegrationScope.test.js`). Nothing about it is
lane-specific and nothing about it is optional.

**The live half** — diffing a branch against the base authority above and
refusing every changed path this table does not authorize — is only a
meaningful question on a lane derived from, and answerable to, that base.

That distinction used to be missing. The guard chose its base ref by trying
`origin/integration/backend-kplus-complimentary-staging-v1`, then the local
branch, then `f2ef091`, and diffing against the first that resolved. Every
branch in this repository contains that commit, so every branch was judged
against this manifest, and every branch doing unrelated work failed for it.
That is not the boundary being strict; it is the boundary being pointed at
lanes it was never about.

Lane membership is therefore **declared, never discovered**:

```
KSCAN_VTO_SCOPE_ENFORCE=1                 this execution is a VTO lane
KSCAN_VTO_SCOPE_BASE_REF=<approved base>  the base authority to judge against
```

| SIGNAL | LIVE DIFF | STATIC CONTROLS |
| --- | --- | --- |
| absent, `0`, or `false` | reported `NOT APPLICABLE`, with the reason | run, and must pass |
| `1` or `true`, base ref resolves | **runs**; any unauthorized path FAILS | run, and must pass |
| `1` or `true`, base ref missing or empty | **FAILS** | run |
| `1` or `true`, base ref unresolvable | **FAILS** | run |
| set to anything else (`ture`, `yes`, …) | **FAILS** | run |

Enforcement fails closed in every direction. "The base ref could not be
resolved, so we are fine" is specifically not available: it would let a real
VTO lane escape its own mutation boundary by breaking one ref, and an
unrecognised value of the enforcement variable is refused rather than read as
OFF so that a typo cannot disarm the guard silently. A base ref named on the
command line still works for local use (`node
scripts/check-vto-live-integration-scope.js origin/integration/...`) and is
fail-closed the same way.

**Where enforcement happens: `.github/workflows/vto-e2e.yml`, job
`scope-guard` ("VTO scope guard (enforced)").** That job classifies the ref
and, on a VTO lane, runs both the guard CLI and
`__tests__/vtoLiveIntegrationScope.test.js` with the signal declared — so the
two live assertions are proven to *execute*, not merely to be skippable. A
pull request is a VTO lane when its branch name carries `vto`, when it
targets the integration branch named under **Base authority** above, or when
its own diff touches a VTO-owned path regardless of what the branch is
called. `__tests__/vtoScopeGuardEnforcementMode.test.js` asserts that the
integration branch the workflow compares against and the one recorded above
cannot drift apart.

That job runs on **pull requests only**, and that is a correctness
requirement rather than a cost saving. The base authority of a change is the
branch it is proposed *into*, and that only exists on a pull request. A push
is proposed into nothing, so any base chosen for it is a guess — which is the
defect being repaired. The first revision of this wiring made exactly that
mistake: on a push it fell back to the integration branch and failed a branch
for work it had legitimately inherited from its real base. Merging is gated
on the pull request, so that is where the boundary is enforced.

The general PR workflow (`.github/workflows/security-code.yml`, `Project
checks`) deliberately does **not** declare the signal. It runs on every
branch, so declaring enforcement there would restore exactly the failure this
separation exists to remove.

`__tests__/vtoScopeGuardEnforcementMode.test.js` proves both modes, every
fail-closed branch, that enforcement can never resolve to a skip, that the
discovery list cannot return, and that the CI wiring above is still present.

---

## Files this lane actually changed

### New

```
types/vtoLive.ts
services/vto/liveVtoNativeModule.ts
services/vto/vtoLiveCapability.ts
services/vto/vtoLiveGarment.ts
services/vto/vtoLiveCameraPermission.ts
services/vto/vtoLiveHarness.ts
services/vto/vtoLiveSession.ts
services/vto/vtoPhotorealHandoff.ts
hooks/useVtoLiveCapability.ts
hooks/useVtoLiveSession.ts
components/vto/VtoModeSelector.tsx
components/vto/VtoLivePanel.tsx
components/vto/VtoLiveErrorBoundary.tsx
scripts/check-vto-live-integration-scope.js
docs/vto-live-integration-manifest.md
docs/vto-integration-defect-ledger.md
__tests__/vtoLiveCapabilityRouter.test.js
__tests__/vtoLivePrivacyBoundary.test.js
__tests__/vtoLivePhotorealHandoff.test.js
__tests__/vtoLiveFeatureGate.test.js
__tests__/vtoLiveSessionState.test.js
__tests__/vtoAiPhotoRegression.test.js
__tests__/vtoLiveIntegrationScope.test.js
```

### Modified

```
types/vto.ts                          one additive union member
constants/featureFlags.ts             three additive constants, all default-OFF
services/vto/vtoFeatureControl.ts     additive nested `live` block in the existing row
services/vto/vtoTelemetry.ts          one allowlisted event + one property
hooks/useVirtualTryOn.ts              one additive action
hooks/useVtoAvailability.ts           two additive result fields
components/vto/TryItOnEntry.tsx       asks the router once, passes the answer down
components/vto/VirtualTryOnSheet.tsx  gated mode selector + Live panel
__tests__/vtoPrivacyAndWiring.test.js VTO-NC-010 enrollment + a new lazy-require guard
```

No existing export was removed, renamed, or narrowed.

---

## Promoted contracts

Only the minimum stable definitions the real client needs. The research
workspace (`kscan-live-vto/`) is **not** a dependency of this app, is not
imported anywhere, and adds nothing to the production bundle.

| PROMOTED DEFINITION | SOURCE PR | SOURCE SHA | SOURCE FILE | WHY REQUIRED |
| --- | --- | --- | --- | --- |
| `LIVE_VTO_COMMANDS` | #291 / #295 | `769db50` / `266ab1a` | `packages/live-vto-contract/src/nativeView.ts`, `packages/native-runtime-contract/src/capturePipeline.ts` | The app must know exactly which messages it may send a Live runtime. Reconciled to #295's later `capturePersonFrame`/`capturePreview` split rather than #291's single `capture()`. |
| `LIVE_VTO_EVENTS` | #291 / #295 | `769db50` / `266ab1a` | `nativeView.ts`, `performanceEvent.ts` | The session reducer's entire input vocabulary. Adopts `privacyStateChanged`/`performanceChanged` per P3-C §8 over #291's `privacyState`/`qualityChanged`+`thermalChanged`. |
| `FORBIDDEN_LIVE_EVENT_PAYLOAD_KEYS` + `findForbiddenLiveDataKey` | #291 | `769db50` | `nativeView.ts` (`FORBIDDEN_EVENT_PAYLOAD_KEYS`), `privacy.ts` (`LOCAL_ONLY_DURING_LIVE`) | The raw-data boundary has to be enforceable in app code, at the one point native events enter. Widened to a SUPERSET of the union of both lists (plus the plural/byte spellings `frames`, `masks`, `imageBytes`) and made recursive. **VTO-HA-001**: as originally written this row was inaccurate -- the list omitted `lightingAnalysis` from `LOCAL_ONLY_DURING_LIVE`, so it was not the union it claimed to be. The union is now asserted mechanically against #291 source by `__tests__/vtoLiveContractPromotion.test.js` rather than maintained by hand. |
| `LiveVtoCapturedFrame`, `assertCleanPersonFrame` | #295 | `266ab1a` | `packages/native-runtime-contract/src/capturePipeline.ts` | The clean-frame rule is the privacy guarantee of the whole Photoreal handoff; it must be enforced in the app, not only in research. |
| `PhotorealIntentState` + transitions + `handlePhotorealFailure` | #295 | `266ab1a` | `packages/photoreal-bridge/src/photorealIntent.ts`, `failureModes.ts` | Proves the handoff is explicit and that no failure ends the Live session. |
| `LiveVtoPrivacyPhase` | #291 | `769db50` | `packages/live-vto-contract/src/privacy.ts` | The local/cloud fence the UI's processing copy depends on. |
| `LiveVtoRuntimeErrorState` + `toLiveVtoRuntimeError` | #295 | `266ab1a` | `packages/native-runtime-contract/src/performanceEvent.ts` (`RuntimeErrorState`, `toRuntimeErrorEvent`) | Keeps provider/ML-native error text off the screen. Extended with the six initialization failures P3-C §16 requires. |
| `LIVE_SUPPORTED_TEMPLATE_FAMILIES` | #291 | `769db50` | `packages/garment-contract/src/garmentDescriptor.ts` | The hard allow-list of what Live can render, which is what makes the Live category set honestly narrower than AI Photo's. |
| `LiveVtoGarmentDescriptor` | #291 | `769db50` | `garmentDescriptor.ts` (strict subset) | The runtime needs identity + image + template family. The rendering fields (silhouette, neckline, closure, texture, material) were NOT promoted: this app has no source of truth for them, and inventing them is exactly the metadata fabrication the research contract forbids. |

**Deliberately not promoted:** `BodyFrame`, segmentation masks, pose
landmarks, the body proxy, the MLS deformation and renderer, and the
device-capability thresholds. Those stay native.

---

## Feature flags

| FLAG | DEFAULT | DEV | STAGING | PRODUCTION |
| --- | --- | --- | --- | --- |
| `EXPO_PUBLIC_VTO_UI_ENABLED` (pre-existing, unchanged) | off | not set | not set — except `staging-certification` = `"true"` | **not set** |
| `EXPO_PUBLIC_LIVE_VTO_ENABLED` (new) | **off** | not set | **not set** | **not set** |
| `EXPO_PUBLIC_LIVE_VTO_HARNESS` (new, dev-only) | off | not set | **not set** | **not set** |

Source-controlled state read from `eas.json` at `f2ef091`, not assumed.
`__tests__/vtoLiveFeatureGate.test.js` asserts no profile defines either new
variable, and that the pre-existing VTO flag's posture is unchanged.

The operator kill switch is the existing `vto_generation` `app_config` row,
extended with an additive nested `live` block. A row written before this
lane — which is every row in every environment — parses to `liveEnabled:
false`. No new control provider was introduced, and no backend row was
written by this lane.

---

## Capability router

`services/vto/vtoLiveCapability.ts#resolveVtoCapability`. Pure, synchronous,
total, fail-closed. Evidence in, decision out; no I/O, so it cannot report
"available" while a probe is outstanding.

Reason ladder, first match wins:

```
feature_disabled      build flag off, or the remote live switch off
device_unsupported    platform is not ios/android, or the module says the device can't
native_module_missing no module registered
runtime_unavailable   module present and device capable, but its runtime isn't ready
garment_unsupported   Live can't render this category (AI Photo still can)
permission_unavailable camera explicitly denied, or no camera
```

`cameraPermission: 'undetermined'` is **not** disqualifying — the prompt
belongs to the Live entry action, not to capability resolution.

`shouldOfferModeChoice` is true only when both modes genuinely work, which is
what keeps a disabled Live tab off a normal customer's screen.

---

## Native adapter expectation

A future module registers as `KScanLiveVto` and exposes `getCapability()`,
`addListener()`, and the ten commands. It is discovered with
`requireOptionalNativeModule` (returns `null` for a missing module rather
than throwing), lazily, so nothing native participates in app startup.

**Registration is not capability.** `describeLiveVtoNativeCapability`
requires the module's own self-check to return `capable === true` **and**
`runtimeReady === true`. Truthy-but-not-true, a throw, a malformed shape, or
a missing method all resolve to "not capable".

**Not compiled, not mounted, not executed.** No Live native module exists in
this repository or in any build; every Live path in this lane is exercised
against the contract and the reducer, never against a runtime.

---

## Backend contract read (read-only)

`supabase/functions/vto-generate/**` @ `f2ef091`, read and not modified.

- **Request:** `{ requestId, origin, person: { dataUri }, garment: { productRef, imageUrl, category, brand, commerceSource }, requestGeneration?, devScenario? }`
- **Response:** `{ requestId, provider, result: { dataUri, mediaType, width, height, latencyMs } }`, or `{ error: { code } }` from the K Scan failure taxonomy.
- **Async model:** synchronous invoke, 45s server generation timeout inside a 55s client ceiling, so a server-classified `provider_timeout` wins the race.
- **Entitlement:** K+ from the canonical `kplus_has_active_entitlement` server predicate, identity from the verified JWT only; VTO performs no direct grant-table read.
- **Quota / reservation / idempotency:** reservation taken before the provider call; `buildVtoIdempotencyKey` keyed on the client's `requestGeneration` intent sequence; `billable: false` releases the attempt.
- **Feature controls:** the `vto_generation` `app_config` row, re-read server-side with the service role.
- **Validation:** person data-URI pattern + size bound, `assertSafeRemoteMediaUrl` (SSRF) on the garment URL, and result media validation.
- **Failure taxonomy:** the 16 `VTO_FAILURE_CODES`, mapped to HTTP status server-side.

The Live → Photoreal handoff produces a `VtoPersonInput` and hands it to the
**existing** store → client → Edge Function chain. It adds no field, no
header, and no alternative shape. The server cannot tell which mode produced
the image, and must not be able to.

---

## P0–P3 repairs

See `docs/vto-integration-defect-ledger.md`. Two P2s and one P3, all inside
the VTO boundary, all fixed with tests.

## P4–P10 findings

Recorded in the ledger, **document-only** per amendment §1. None implemented.

---

## Production enablement

```
NO
```

The PR is safe to merge without exposing Live: the flag is off by default and
set in no profile, the remote switch is off in every existing row, and no
native module exists to satisfy the capability check even if both were on.
