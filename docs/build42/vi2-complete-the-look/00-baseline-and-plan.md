# Build 42 — Visual Intelligence 2.0 · Elise Complete the Look · Style DNA Lite

Baseline, source of truth and implementation boundaries (Deliverable A). Recorded 2026-12-01.
Build 42 is an internal engineering designation and must not appear in customer copy.

Public repository: this record carries source and Staging facts only. Anything about Production
is tracked privately with the owner.

## 1. Source of truth

| Line | Branch | SHA at start | Notes |
|---|---|---|---|
| Backend authority | `rebuild/backend-authority-v2` | `ff2db9b6` | contains #764, #765, #769 (Scanner, default OFF), #733 (OC-01), VTO #771–#774 |
| Mobile authority | `integration/build35-v1-convergence` | `6b4ecf60` | Build 35 release line; no Build 42 mobile integration branch exists |
| `master` | `master` | `f46e923e` | not an authority for this work |

No Build 42 integration branch exists. Each lane below branches from the authority tip above,
never from another unmerged lane.

## 2. Capability state matrix

"Deployed" means present in the Staging function bundle; "enabled" means the Staging flag is on.
Staging `scan-identify` is v108 and `stylechat-generate` v162 (read-only `supabase functions list`);
both predate the Build 42 Scanner merges.

| Capability | In authority source | Mobile integrated | Tests | Deployed (Staging) | Enabled (Staging) | Reachable |
|---|---|---|---|---|---|---|
| #764 per-offer match confidence | yes | passes through untouched; renders nothing | yes | **no** | no | no |
| #765 139-case benchmark + docs | yes (tooling) | n/a | yes | n/a | n/a | offline only |
| #769 identity-aware ranking | yes | n/a (backend) | yes | **no** | no | no |
| v124 graded commerce identity | yes | n/a | yes | yes | `BACKEND_SCANNER_INTELLIGENCE_ENABLED` **off** | no — `probable` and model-level evidence unreachable |
| VRI-03 H1–H4b | yes | n/a | yes | yes | on | yes |
| #733 OC-01 read-only commerce tools | yes | product cards (#734/#739) | yes | yes | on | yes, on request |
| #405 Wardrobe Concierge V2 (owned-only outfits) | yes (`style-outfit-generate`) | client gated by `EXPO_PUBLIC_AI_STYLIST_BACKEND_ENABLED` | yes | yes | client off | no for the unversioned path |
| Elise advice E-4 (intents, retrieval, scoring, gap, multi-look) | yes | Concierge evidence surface | yes | yes | on | yes for text-anchored turns |
| Elise visual-context envelope (scan anchor) | yes | handoff sends `activeContext` | yes | yes | `ELISE_CONTEXT_NORMALIZATION_V1_ENABLED` **off** | **no** — see B42-CTL-03 |
| Signature Style (server, K+) | yes | yes | yes | yes | per K+ | yes |

## 3. Reusable authorities (not rebuilt)

* **Confidence:** `scan-identify/matchConfidence.ts` (verified_exact / probable / similar / unsupported). No competing class system was added.
* **Ranking:** `scan-identify/identityRanking.ts` (#769). No second ranking pipeline.
* **Brand evidence:** `scan-identify/brandEvidence.ts`, v124 `CommerceIdentityEvidence`.
* **Outfits around a scanned item:** the Elise advice pipeline (`stylechat-generate/eliseAdvicePipeline.ts`): actor-scoped retrieval, deterministic compatibility scoring, census-scoped gap language, ownership prose guard, Concierge display facts. `style-outfit-generate` accepts only an owned anchor, so it cannot anchor on a scanned item.
* **Commerce for a missing piece:** OC-01 read-only broker (model-invoked, on the customer's request).
* **Preferences:** Signature Style (server-derived aggregate) and local Signature Style preferences.

## 4. Baseline tests (this host, Windows, Deno 2.8.2)

| Suite | Base `ff2db9b6` | Notes |
|---|---|---|
| `scan-identify` (Deno, incl. TYPECHECK GATE) | 505 pass / 0 fail | `--allow-run` is required for the typecheck gate |
| `stylechat-generate` (Deno, incl. TYPECHECK GATE) | 461 pass / 0 fail | same |
| Edge parity / authority verifier / manifests | pass | the authority verifier fails on any dirty tree by design |

Known environment limitation: worktrees whose `node_modules` was created by Deno (not `npm ci`)
fail Node tests that `require('js-yaml')`; those pass in CI.

## 5. Benchmark and live baseline

The 139-case benchmark (#765; 117 development / 22 holdout) is reproducible offline. A live
baseline still needs Staging inference spend and a quota plan (the 30 image scans per actor per
day limit makes the development split nine quota-days for one actor). **No live measurement was
taken in this phase**, so no accuracy, recall or false-exact figure is claimed.

## 6. Second-pass cost and latency model (A1)

Inputs: selected-item request envelope ≈ 4,032 input tokens and the 2,048-token output cap; the
Gemini price record dated 2026-07-29 (must be re-retrieved before any paid run) gives an upper
bound of about **$0.021 per extra call** (≈ $0.043 with the retry ceiling).

| Quantity | Value | Basis |
|---|---|---|
| Extra calls per eligible journey | ≤ 1 | `SECOND_PASS_MAX_ADDITIONAL_PASSES` |
| Trigger frequency | **unknown** | measured by the shadow log once enabled in Staging |
| Cost per 1,000 eligible scans | ≤ $21 (≤ $43 with retries) | upper bound above |
| Cost per 1,000 scans | trigger rate × the above | — |
| Latency | + one selected-item call, sequential: Staging p50 6.4 s / p95 8.4 s (n = 20) | `scan_commerce_events` |
| Caching | none possible across customers (images are private); a per-request result is not reused | — |
| Failure mode | provider error/timeout → keep the first pass (no retry beyond the existing ceiling) | design |
| Kill switch | the shadow flag; no execute mode exists | — |

The selected-item path is **already above the sub-five-second target** before any second pass, so
a sequential second pass cannot clear acceptance gate 5 as designed. A real second pass would need
an asynchronous "refine" step that never blocks the first actionable result, plus benchmark
evidence that it lifts exact-product recall without raising false verified-exact claims.

## 7. Implementation boundaries for this phase

| PR | Branch | Scope | Flag (default OFF) |
|---|---|---|---|
| A (#775) | `research/b42-vi2-baseline-v1` | this record | — |
| B (#776) | `feature/b42-scanner-second-pass-shadow-v1` | deterministic eligibility + closed-code shadow log; **no extra call** | `SCANNER_SECOND_PASS_SHADOW_V1_ENABLED` |
| C (#777) | `feature/b42-elise-complete-the-look-core-v1` | anchored occasion looks inside the existing advice pipeline | `ELISE_COMPLETE_THE_LOOK_V1_ENABLED` |
| D (#778) | `feature/b42-complete-the-look-entry-v1` (mobile line) | one pre-fill chip in Elise conversations opened from a Scanner result | `EXPO_PUBLIC_ELISE_COMPLETE_THE_LOOK_V1` |
| E | — | Style DNA Lite: **deferred** (section 9) | — |

Activation dependencies for Complete the Look from a scan (owner decisions, not taken here):
`ELISE_CONTEXT_NORMALIZATION_V1_ENABLED`, `ELISE_COMPLETE_THE_LOOK_V1_ENABLED`, a governed
deploy of `stylechat-generate`, and an owner-ratified EAS profile edit for the mobile flag.

## 8. Defect ledger (this phase)

| ID | Sev | Finding | Evidence | Status |
|---|---|---|---|---|
| B42-CTL-01 | P2 | Multi-look around a scanned anchor fills the anchor's role again (a second jacket around a scanned leather jacket) and can drop the top. | `eliseCompleteTheLook.test.ts` "DEFECT B42-CTL-01" reproduces it on the legacy builder with Concierge on | Repaired behind `ELISE_COMPLETE_THE_LOOK_V1_ENABLED` (PR C) |
| B42-CTL-02 | P2 | "Complete the look" misses the `wardrobe_gap` phrase (`complete (this )?look`), falls to `general_style_advice`, and builds no looks. | pipeline test "flag OFF is byte-identical" asserts the pre-existing intent | Repaired behind the flag, only when a visual anchor exists |
| B42-CTL-03 | P2 | With `ELISE_CONTEXT_NORMALIZATION_V1_ENABLED` off (Staging), no visual-context envelope is built, so the advice pipeline never sees the scanned item as an anchor; scan-anchored advice (`style_current_item`, Complete the Look) cannot resolve it. | `stylechat-generate/index.ts` builds the envelope only under that flag; Staging flag read as unset | Not repaired — activation decision with a wider blast radius than this lane |
| B42-CTL-04 | P3 | Legacy `missingPieceCodes` are Closet-wide and identical on every look. | `buildMultiLooks` copies `wardrobeGap.gapCodes` into each look | Repaired behind the flag (per-look codes) |
| B42-CTL-05 | P2 | The ownership prose guard recognises "you already have …" but keeps **possessive** claims ("pair it with your black heels", "add your brown loafers") about garments the customer does not own. It also stands down when the shortlist is empty. | `eliseCompleteTheLook.test.ts` "DEFECT B42-CTL-05" on the unchanged default guard | Repaired for Complete the Look turns (opt-in `possessiveClaims`, guard forced on). **The default guard on other Concierge turns is unchanged** — owner decision whether to widen it |
| B42-VI2-01 | P3 | In the deferred flow a shelf-informed second image pass is impossible without retaining images server-side (image request completes before commerce; `commerce_only` has no image). | request-mode routing in `scan-identify/index.ts` | Design constraint; eligibility is identification-only |
| B42-VI2-02 | P3 | Selected-item latency already exceeds the sub-five-second target (Staging p50 6.4 s / p95 8.4 s). | `03-baseline.md` telemetry | Open; blocks any sequential second pass |
| B42-VI2-03 | P3 | v124 graded identity is off in Staging, so `probable` (#764) and model-level second-pass triggers cannot fire there. | Staging flag read | Open; activation decision |
| B42-VI2-04 | P4 | A logo-only verified brand is invisible to per-offer match metadata on image paths: `normalizeIdentification` drops `logo_brand`/`logo_confidence`, so `resolveScannerBrandEvidence(completedNormalizedId)` reports unverified. Under-claims only (no false verification: the projection nulls conflicting wordmarks first). | `scan-identify/index.ts` `annotateScannerMatchMetadata(…, completedNormalizedId)` | Recorded; a fix changes a live label and must be flag-gated |
| B42-ENV-01 | P4 | `ELISE_TELEMETRY_V1_ENABLED` is off in Staging, so Complete the Look telemetry would not be emitted. | Staging flag read | Enable with the feature for measurement |
| B42-PAR-01 | P4 | The cross-path parity manifest already differs between the backend authority and the mobile line (since #764); every governed backend edit widens the gap until convergence. | `git diff` of `config/cross-path-parity-manifest.json` | Converge at integration |

## 9. Style DNA Lite decision — DEFERRED

The gates for A and B are source-level only (nothing deployed or measured), and the candidate
fields largely exist already as Signature Style (server-derived, aggregate-only, deletion-covered)
plus editable local Signature Style preferences. A separate "Style DNA" would duplicate that
authority. Revisit only with a predefined recommendation-quality metric and a plan that extends
Signature Style rather than adding a parallel profile.

## 10. Proposed experiment gates

* **Second pass:** shadow trigger rate measured over ≥ 7 Staging days; then a development-split A/B
  (second pass vs none) showing exact-product recall@3 up, false verified-exact unchanged (0), and a
  non-blocking delivery design that keeps first-actionable p95 at or below the current value.
  The holdout split is run once, after thresholds are frozen.
* **Complete the Look:** with the three server flags on in Staging, a scripted set of scanned
  anchors × Closet fixtures (empty, small, mixed) checks: zero owned claims without an owned
  reference, zero doubled anchor roles, generic mode labelled on empty Closets, and p95 turn latency
  unchanged within noise (the core adds no model or provider call).
