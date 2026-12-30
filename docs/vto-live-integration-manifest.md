# Live VTO — P3-C Integration Manifest

The authoritative record of what this lane is allowed to touch, what it
actually touched, and why. `scripts/check-vto-live-integration-scope.js`
parses the **Authorized mutation boundary** table below and fails if the
branch's diff reaches outside it, so this document is a control rather than a
description.

---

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
| `docs/vto-hostile-audit-ledger.md` | The full-program hostile audit's own defect ledger (P0-P3 repairs, P4-P10 findings, A-T state matrix, human/device holds). Declared here rather than granted by widening a pattern: the guard refused it, which is the guard working. | Hostile audit brief §41; amendment §26 |
| `scripts/check-vto-live-integration-scope.js` | The P3-C scope guard itself. | Amendment §7 |
| `__tests__/vto*` | VTO-specific tests, including the strengthened VTO-NC-010 dependency guard. | P3-C §30, §31; amendment §4 |
| `vto-phase4-pipeline/**` | Phase 4's garment-asset automation pipeline — an isolated, local/batch Node.js tool that turns a product source image into a `.ksgarment`-shaped asset or an explicit rejection. Not a runtime dependency of the app: nothing under `services/`, `components/`, `hooks/`, or `app/` imports from it, and it is not listed in the root `package.json`. | K Scan AI Live VTO Phase 4 brief §5, §27; `docs/vto-phase4-source-authority.md` |
| `docs/vto-phase4-*` | Phase 4's own source-authority, corpus-discovery, corpus-request, and defect-ledger documentation, required by the Phase 4 brief's own reporting sections. | Phase 4 brief §3, §7, §9, §50 |
| `fixtures/vto-phase4/**` | Generated `.ksgarment` asset bundles (manifest + texture + alpha), every one derived from a SYNTHETIC (procedurally drawn) or already-committed AUTHORIZED_FIXTURE source — never uncommitted real retailer imagery. | Phase 4 brief §27 (local/generated development artifacts storage location) |
| `evidence/vto-phase4-assets/**` | The batch-run report, Gate E economics report, and automated-correction log the Phase 4 brief requires as review evidence. | Phase 4 brief §27, §38, §45 |
| `evidence/vto-phase4-gate-e/**` | The Gate E (real catalog economics) certification evidence set the Gate E brief requires by exact path: `cohort-manifest.json`, `results.jsonl`, `summary.json`, plus the access-probe image-format census. Derived metadata only — content hashes, formats, dimensions, byte counts and host names. No source image bytes, no product titles, no store names: retailer-imagery rights are UNKNOWN, so nothing beyond the hash/diagnostic class permitted by the brief is retained. Declared as its own row rather than by widening `evidence/**`. | K Scan AI Live VTO Phase 4 Gate E brief §50 (required machine-readable evidence), §19-§20 (retention limits); `docs/vto-phase4-gate-e-rights.md` |
| `tsconfig.json` | One additive `exclude` entry (`vto-phase4-pipeline/**`), alongside the two that already exist for `supabase/functions/**` and `qa/**`, so the root TypeScript project does not try to compile Phase 4's isolated package against its own separate `node_modules`. | `docs/vto-phase4-defect-ledger.md` PHASE4-009 |
| `scripts/vto-e2e/read-gates.mjs` | The manual Staging readiness job needs a fixed synthetic-account check that submits no media and distinguishes the VTO and receipt switches from provider failures. No generation, reservation or Production route. | B42-ACT-01 management amendment 03, sections 2 and 4, PR #834 |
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
| `supabase/functions/vto-generate/vtoResultValidation.test.ts` | VTO-005 deterministic image container, intrinsic size, corrupted/truncated payload, and stated-dimension regressions; no paid provider or customer image. | Owner-approved VTO-005 source repair and validation evidence, October 15, 2026 |
| `supabase/functions/vto-generate/vtoResultValidation.ts` | VTO-005 owner-authorized validation of returned JPEG/PNG/WebP dimensions and container integrity before reporting a paid result as displayable. Exact validation seam only; no unrelated media pipeline change. | Owner instruction October 15, 2026, VTO-001–005 focused repair; VTO audit VTO-005 |
| `supabase/functions/vto-generate/vtoHandler.test.ts` | VTO-002/003 changes the handler's attempt token and settlement acknowledgement injection contracts; update existing deterministic tests to match the governed v2 RPC behavior. | Owner-authorized VTO-001–005 targeted repair, October 15, 2026 |
| `supabase/functions/vto-generate/vtoIntelligence.ts` | Default-off preview and bounded refinement metadata, no execution. | Build 42 Integrated Intelligence and Fidelity V1 directive WP1–5 |
| `supabase/functions/vto-generate/vtoHandoffs.ts` | Server-only projections of validated Scanner, Elise and session evidence. | Build 42 Integrated Intelligence and Fidelity V1 directive WP2 |
| `supabase/functions/vto-generate/vtoOutfit.ts` | VTO 2.0 outfit contract v1: validates and resolves a top+bottom outfit, each garment independently authorized through the existing commerce/owned/user-supplied resolvers, into ONE provider request. Default-OFF behind the nested `outfit` control. Exact path only. | Owner directive "VTO Evolution 2.0 — Outfit Intelligence and Virtual Dressing" Phase B (2026-12-09); PR #788 |
| `supabase/functions/vto-generate/vtoOutfit.test.ts` | Deterministic outfit-contract regressions (control off, four source combinations, conflicts, no fabricated top, SSRF, idempotency, released-client compat); injected provider, no paid requests. Exact test only. | Owner directive "VTO Evolution 2.0 — Outfit Intelligence and Virtual Dressing" Phase B (2026-12-09); PR #788 |
| `supabase/functions/vto-generate/vtoFeatureControl.ts` | Adds the nested default-OFF `outfit` control (anything but literal `enabled: true` is disabled) to the existing `vto_generation` row normalizer; no other control changes, no migration. Exact path only. | Owner directive "VTO Evolution 2.0 — Outfit Intelligence and Virtual Dressing" Phase B (2026-12-09); PR #788 |
| `docs/vto-evolution-2/provider-capability.md` | VTO 2.0 provider-capability evidence, authority-rule table, unrun priced paid-test matrix and activation plan. Documentation only. | Owner directive "VTO Evolution 2.0 — Outfit Intelligence and Virtual Dressing" Phase B (2026-12-09); PR #788 |
| `supabase/migrations/20261016001500_vto_attempt_scoped_settlement.sql` | Additive VTO-002/003 paid-attempt id, service-only CAS reservation/settlement and privacy-safe reconciliation receipts, applied Staging-first under release hold. Exact migration; does not replay historical Staging migrations. | Owner-authorized VTO-001–005 paid transaction repair and Staging-first rollout request (2026-10-15) |
| `supabase/migrations/20261123183230_vto_fence_accepted_task_replay.sql` | Preserve the original reservation and provider receipt when a failed accepted task is replayed. Scope covers this exact migration for source review. | Build 41 VTO refinement, issue #770. Staging and Production approval gates apply. |
| `supabase/functions/vto-generate/vtoReservation.ts` | VTO-001/002/003 owner-authorized paid-generation transaction repair: switch the backend to attempt-specific reservation and verified settlement, preserving K+ authority and fail-closed database behavior. Exact file only; no cross-feature scope expansion. | Owner instruction October 15, 2026, focused VTO-001–005 repair; audit defect register VTO-002/003 |
| `supabase/functions/vto-generate/vtoHandler.ts` | Build 35 post-Kimi VTO result-loop repair: map quota exhaustion, duplicate in-flight requests, and provider throttling at the server boundary, including bounded `Retry-After` semantics. Exact path only. | Owner-authorized Build 35 VTO post-Kimi integration audit §3, §13, §17 (2026-10-04) |
| `supabase/functions/vto-generate/vtoOwnedGarment.ts` | Build 35 pre-RC integration blocker B35-R010: add the authenticated canonical owned-Closet garment resolver, actor ownership recheck, ready-media validation, fixed private bucket/path resolution, short-lived signing, and stable media identity required for the Closet → VTO seam. Exact runtime path only; caller-supplied storage URLs, category, and ownership remain untrusted. | Owner-authorized Build 35 R&D integration/system-health pass, blocker B35-R010 (2026-10-05); tested implementation commit `bff2358727a9f956ede55cead50af15a0824baf3` |
| `supabase/functions/vto-generate/vtoOwnedGarment.test.ts` | Backend regression coverage for B35-R010: canonical owned-item lookup, foreign/deleted/missing-media denials, private-media signing, category enforcement, source identity, quota/provider suppression on denial, and duplicate/retry behavior. Exact test path only. | Owner-authorized Build 35 R&D integration/system-health pass, blocker B35-R010 (2026-10-05); tested implementation commit `bff2358727a9f956ede55cead50af15a0824baf3` |
| `supabase/functions/vto-generate/providers/aiLabToolsProvider.ts` | Build 35 post-Kimi VTO result-loop repair: preserve the provider-selected server architecture while translating provider throttling into the bounded VTO failure contract. No provider selection or credential enters the client. | Owner-authorized Build 35 VTO post-Kimi integration audit §3, §13, §17 (2026-10-04) |
| `supabase/functions/scan-identify/phase2b4CrossPath.test.ts` | Build 35 post-Kimi offer-code integration must register `kplus-offer-redeem` in the repository-wide privileged-backend inventory. This is an exact governance-test mutation only; no scan-identification runtime source is authorized. | Owner-authorized Build 35 VTO post-Kimi integration audit §4-§10, §16 (2026-10-04) |
| `docs/vto-customer-activation-discovery.md` | Build 35 VTO customer activation record: the eligibility source, K+ seam, consent routing, Home/cue lifecycles, awareness-state scope, telemetry attribution and the #455/#457 convergence notes the activation brief requires. Declared as an exact path rather than by widening `docs/vto-*`. | Owner-authorized Build 35 VTO Customer Activation & Discovery V2 brief §30 (2026-10-04) |
| `hooks/useVtoAwareness.ts` | Build 35 VTO customer activation: the React bindings that gather the discovery model's inputs (build flag, remote row, canonical K+ summary, running try-on session, K+ commerce state) for the Home introduction and the first-use cue. It decides nothing itself and imports nothing that can choose a photo, reach a camera, or call the try-on client; it is enrolled in the VTO-NC-010 import allowlist. Declared as an exact path rather than by widening to `hooks/useVto*`: the guard refused it, which is the guard working. | Owner-authorized Build 35 VTO Customer Activation & Discovery V2 brief §11 (shared discovery model), §13 (customer surfaces) (2026-10-04) |
| `supabase/functions/vto-generate/vtoUserSuppliedGarment.ts` | Recover #521's exact bounded inline-garment validator onto canonical backend authority; preserve decoded bytes, MIME, encoding and content hash checks. | Build 35 convergence and repair briefs (2026-10-08), §4 and addendum §3; exact approved source `fbe96bb8935914dd1dfe540e778e2f7c89cb1733` |
| `supabase/functions/vto-generate/vtoUserSuppliedGarment.test.ts` | Recover the existing validator/handler regression suite, including zero-dispatch rejection and log privacy controls. | Same Build 35 authority and source as above |
| `supabase/functions/vto-generate/vtoEligibility.ts` | Recover inline-source eligibility while preserving canonical category denial. | Same Build 35 authority and source as above |
| `supabase/functions/vto-generate/providers/mockProvider.ts` | Recover inline-source adapter contract used by deterministic source tests; this provides no real-provider proof. | Same Build 35 authority and source as above |
| `supabase/functions/vto-generate/providers/mockProvider.test.ts` | Recover the existing adapter regression assertions for the inline source. | Same Build 35 authority and source as above |
| `supabase/functions/vto-generate/providers/aiLabToolsProvider.test.ts` | Recover real-adapter source regressions for bounded inline media serialization; tests do not invoke the paid provider. | Same Build 35 authority and source as above |
| `supabase/functions/stylechat-generate/eliseCompleteTheLook.ts` | Adds the fixed, editable "style with my wardrobe" request matcher used by the VTO 2.1 product handoff. Pure function; existing Complete the Look matching unchanged. Exact path only. | Owner directive "Build 42, VTO 2.1: Wardrobe Gap, Intelligent Replacement and Closet Growth Integration" (2026-12-09); PR #796 |
| `supabase/functions/stylechat-generate/eliseAdvicePipeline.ts` | Routes that request to the EXISTING Complete the Look path only when `ELISE_STYLE_WITH_WARDROBE_V1_ENABLED` is on; Complete the Look, multi-look and envelope gates still required. Default OFF; no new model call. Exact path only. | Owner directive "Build 42, VTO 2.1: Wardrobe Gap, Intelligent Replacement and Closet Growth Integration" (2026-12-09); PR #796 |
| `supabase/functions/stylechat-generate/eliseConfig.ts` | Two default-OFF env flags (`ELISE_STYLE_WITH_WARDROBE_V1_ENABLED`, `ELISE_VTO_REPLACEMENT_INTENT_V1_ENABLED`); no other flag changes. Exact path only. | Owner directive "Build 42, VTO 2.1: Wardrobe Gap, Intelligent Replacement and Closet Growth Integration" (2026-12-09); PR #796 |
| `supabase/functions/stylechat-generate/eliseVtoReplacementIntent.ts` | Closed-vocabulary replacement intent for the active Studio look: request-shape parser, prompt block, `<vto_intent>` extraction and strict validation (unknown kinds, extra keys, ids, URLs, inapplicable values rejected). Kept out of the `<actions>` contract. Default OFF. Exact path only. | Owner directive "Build 42, VTO 2.1: Wardrobe Gap, Intelligent Replacement and Closet Growth Integration" (2026-12-09); PR #796 |
| `supabase/functions/stylechat-generate/eliseVtoReplacementIntent.test.ts` | Deterministic regressions for the replacement-intent contract and its handler wiring; no model call. Exact test only. | Owner directive "Build 42, VTO 2.1: Wardrobe Gap, Intelligent Replacement and Closet Growth Integration" (2026-12-09); PR #796 |
| `supabase/functions/stylechat-generate/eliseStyleWithWardrobe.test.ts` | Deterministic regressions: commerce anchor stays `discovered` (never owned, no row read, no URL), Complete the Look from owned rows only, flag-off and gate-bypass controls. Exact test only. | Owner directive "Build 42, VTO 2.1: Wardrobe Gap, Intelligent Replacement and Closet Growth Integration" (2026-12-09); PR #796 |
| `supabase/migrations/20261221190000_vto_financial_release_guard.sql` | FIN-01: every VTO release path (v2 settle and legacy v1) refuses an attempt carrying a provider receipt, acceptance, uncertainty, result digest or started reconciliation; legacy v1 never acts on a v2 attempt or re-settles a terminal row; service_role loses EXECUTE on the three legacy v1 RPCs. Exact forward migration; the replay fence 20261123183230 is not rewritten. | Management directive B42-REM-01A "Financial Integrity Engineering and Closeout" (2026-12-21), FIN-01/FIN-02/FIN-03; draft PR only, no hosted application, deployment or schedule |
| `supabase/migrations/20261221190500_vto_reconciliation_escalation.sql` | FIN-02: additive reconciliation audit/escalation columns, exponential backoff and escalation exclusion in the existing claim RPC, and a service-only record RPC that never changes status, attempts, quota or a receipt. Requires 20261221190000. Exact forward migration. | Management directive B42-REM-01A "Financial Integrity Engineering and Closeout" (2026-12-21), FIN-01/FIN-02/FIN-03; draft PR only, no hosted application, deployment or schedule |
| `supabase/migrations/20261229180000_vto_reconciliation_interrupted_last_claim.sql` | FIN-02: replaces only `claim_vto_reconciliation_v2` so an attempt interrupted after its sixth claim is escalated instead of stranded. Same signature, owner, grants, claim limit and backoff; never settles, releases, polls or changes quota. Requires 20261221190500. Exact forward migration. | Management directive Build 42 ACT-01 / AM09 (2026-12-29), section 8; preparation only, no hosted application or schedule |
| `supabase/functions/vto-generate/vtoReconciler.ts` | FIN-02: bounded, evidence-based reconciliation pass over the existing claim/settle authorities and the provider's poll-only recover; never releases, refunds, generates or logs identifiers/media. Not imported by the vto-generate entrypoint; activation is separately authorized. Exact path only. | Management directive B42-REM-01A "Financial Integrity Engineering and Closeout" (2026-12-21), FIN-01/FIN-02/FIN-03; draft PR only, no hosted application, deployment or schedule |
| `supabase/functions/vto-generate/vtoReconciler.test.ts` | FIN-02 deterministic regressions with a mocked provider and in-memory compare-and-set store; no network, no provider calls. Exact test only. | Management directive B42-REM-01A "Financial Integrity Engineering and Closeout" (2026-12-21), FIN-01/FIN-02/FIN-03; draft PR only, no hosted application, deployment or schedule |
| `supabase/functions/vto-generate/fin03SettledByRecovery.test.ts` | FIN-03: permanent reproduction of the false authorization failure after a duplicate recovery settled the same attempt, plus the fail-closed matrix (actor, key, attempt, task, unreadable record, entitlement). Exact test only. | Management directive B42-REM-01A "Financial Integrity Engineering and Closeout" (2026-12-21), FIN-01/FIN-02/FIN-03; draft PR only, no hosted application, deployment or schedule |
| `supabase/functions/vto-reconcile/index.ts` | FIN-02 entrypoint: binds the existing bounded reconciler to service-role authorities. No generation, release or refund path. Exact path only. | Management directive "Build 42 Management Course Correction" (2026-12-22): complete the VTO reconciliation implementation |
| `supabase/functions/vto-reconcile/handler.ts` | FIN-02 authority chain: dedicated secret, OFF-by-default control, pollable provider checked before any claim, 1..10 poll budget, counts-only output. Exact path only. | Management directive "Build 42 Management Course Correction" (2026-12-22): complete the VTO reconciliation implementation |
| `supabase/functions/vto-reconcile/handler.test.ts` | Deterministic FIN-02 entrypoint regressions; no network, no provider calls. Exact path only. | Management directive "Build 42 Management Course Correction" (2026-12-22): complete the VTO reconciliation implementation |
| `supabase/functions/vto-reconcile/config.toml` | `verify_jwt = false`; the caller is authenticated by the dedicated secret. Exact path only. | Management directive "Build 42 Management Course Correction" (2026-12-22): complete the VTO reconciliation implementation |

### Explicitly NOT authorized, and not touched

`supabase/functions/vto-generate/**` except the exact Build 35 paths authorized
above (all other files remain read only), the Commerce implementation, the
scan/identification runtime pipeline (the exact cross-path privilege inventory test above is governance-only), checkout, closet, packing,
Elise, analytics infrastructure except the two exact audit repair files above, unrelated hooks/services/components,
deployment workflows, release credentials, and staging/production backend
configuration. `eas.json` was **read and not modified** — the Live flag is
default-OFF by absence, which needs no profile entry.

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
