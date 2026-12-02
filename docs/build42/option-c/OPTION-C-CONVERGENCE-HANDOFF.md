# Option C convergence: OC-02 / OC-03 / OC-04 integration handoff

Internal engineering record for the combined certification campaign. Source-level facts only.
Nothing here is deployed, migrated, enabled or customer-reachable.

## 1. Source authority and lineage

| Item | Value |
|---|---|
| Canonical backend authority at start and end | `rebuild/backend-authority-v2` @ `5929531d` |
| Convergence branch / PR | `integration/b42-option-c-convergence-v1`, draft PR #782 (do not merge until the combined campaign) |
| OC-02 | #731 `df31888b`, merged onto the authority by #781 `41016203` (#781 untouched) |
| OC-03 | #732 `92693411`, `--no-ff` merge, zero conflicts |
| OC-04 | #736 `bd6c7a24`, `--no-ff` merge, zero conflicts; its 3 `AUTHORITY_REF_MISMATCH` failures are resolved by lineage, with no gate change |
| Historical evidence | #730/#731/#732/#736 branches and the `docs/build36/...` proposals and evidence are preserved unchanged |

No Scanner, Elise, OC-01, VTO, Packing, Dressing Room or account-deletion source is modified.
`cross-spawn` stays at 7.1.0. `tools/oc04-postgres` keeps its own `pg`-only lockfile.

## 2. What this branch adds on top of #731/#732/#736

| Area | Module | Purpose |
|---|---|---|
| B1/B2 | `customerAuthorization/authorityBindings.ts` | Verified actor and account (`requireUser`, `isEligibleAccountActor`), lifecycle (`assertAccountActive`), consent (`requireGeminiConsent` plus `ai_processing_permissions.revision`), K+ (`kplus_has_active_entitlement`). Only `save_watchlist` is ever permitted. |
| shared | `customerAuthorization/authorityEvidence.ts` | Single derivation of the permission epoch and the `save_watchlist` target, used by OC-02 and OC-03. OC-03 refuses execution unless both are byte-identical to the snapshot. |
| B3 | `customerAuthorization/targetResolver.ts` | Targets come only from the OC-01 actor- and conversation-bound reference index. Direct listings from enabled Watchlist providers only. No product table is invented. |
| B4/B5 | `optionCRuntime/confirmationHandler.ts` | Structured inspect/present/decide/revoke API. No natural-language path. Closed public projection. `executed` is always false. |
| B6 | `optionCRuntime/runtime.ts` | `PostgresRepository` over OC-04's physical-connection driver (bounded deadlines; uncertain COMMIT is never replayed). OC-02 services and OC-03 executor gated per stage. |
| B7 / C | `supabase/migrations/20261202052900_oc02_customer_authorization.sql`, `…052906_oc03_governed_watch_execution.sql` | Governed schema; account-deletion cascade; retention. |
| D | `governedExecution/authorityGuards.ts` | OC-03 guards on the real tables, `FOR SHARE` on the execution connection. |
| F | `optionCRuntime/eliseProposalBridge.ts`, `optionCRuntime/clientContract.ts` | Elise suggestion → OC-02 proposal (model-safe summary). Client confirmation contract for the mobile line. |
| G | `optionCRuntime/featureControls.ts` | Three independent default-OFF stages on `app_config`; no new secrets. |
| E | `.github/workflows/option-c-real-postgres.yml` (branch `test/option-c-real-postgres-v1` only) | Isolated real-PostgreSQL certification: no secrets, own container. |

## 3. Capability matrix (source level)

| Capability | Source | Integrated in #782 | Local tests | Real PostgreSQL | Migration prepared | Staging | Production | Enabled | Customer-accessible |
|---|---|---|---|---|---|---|---|---|---|
| OC-01 read-only tools | yes | already canonical (#733) | yes | n/a | existing | deployed | deployed | as before | as before |
| OC-02 proposal generation | yes | yes | yes | yes | yes | no | no | no | no |
| OC-02 authorization (present/decide) | yes | yes | yes | yes | yes | no | no | no | no |
| OC-02 revocation | yes | yes | yes | yes | yes | no | no | no | no |
| OC-02 execution handoff | yes | yes | yes | yes | yes | no | no | no | no |
| OC-03 `save_watchlist` execution | yes | yes | yes | yes (21/21) | yes | no | no | no | no |
| OC-04 concurrency protection | yes | yes | yes | yes | n/a | no | no | no | no |
| OC-04 recovery | yes | yes | yes | yes | n/a | no | no | no | no |
| Elise integration (bridge) | yes | not wired into stylechat-generate | yes | n/a | n/a | no | no | no | no |
| Client confirmation | contract only | n/a (mobile line) | yes | n/a | n/a | no | no | no | no (no released UI) |
| Telemetry | metadata-only hooks | yes | yes | n/a | n/a | no | no | no | n/a |

## 4. Database

- **Versions:** `20261202052900` (OC-02), then `20261202052906` (OC-03, `applyAfter` OC-02). Created with the Supabase CLI from the historical proposals.
- **Review changes:**
  - OC-02 `proposals.actor_id` and `limits.actor_id` now cascade from `auth.users`. The proposal had no account-deletion path (B42-OC-RET-01, P2).
  - The OC-03 ledger gains `retain_until`, defaulting to 90 days pending ratification.
  - `oc03_execution.purge_retained_ledger(limit)` is terminal-only and SECURITY DEFINER, executable by `service_role` only, which still has no direct DELETE. It is not scheduled.
- **Isolation:** private schemas; RLS enabled and forced; `service_role` only; no `anon`/`authenticated` access; no public RPC.
- **Authority manifest:** both versions `KNOWN_FUTURE_UNAPPLIED` for Staging and Production. Replayed read-only against both live ledgers: `ok`, zero unexplained drift, nothing selected for execution. Compatible with the #780 VTO fence reconciliation, which this branch does not touch.
- **Retention (management decision 2026-12-02):**
  - Proposal life is at most 120 s, bounded by offer expiry.
  - Expired, rejected and revoked proposals are kept 7 days.
  - Confirmation tokens are valid only while `awaiting_customer_approval`.
  - Execution receipts are kept 90 days, pending ratification.
  - The proposal purge never removes a proposal whose OC-03 execution is still `reserved`, `executing` or `outcome_uncertain`.
  - Proven, with a mutation caught: cleanup keeps evidence, cannot replay, protects pending reconciliation, and leaves nothing after account deletion.
  - No purge is scheduled anywhere.
- **Account deletion:** every Option C row cascades from `auth.users`. The tables are in private schemas, so, as with the wearable precedent, they are not added to the public `USER_DATA_RESOURCES` registry. The cascade is pinned by `__tests__/optionCRetention.test.js`.

## 5. Security and hostile-audit ledger (this pass)

| ID | Sev | Finding | Status |
|---|---|---|---|
| B42-OC-RET-01 | P2 | OC-02 tables had no account-deletion cascade | Repaired in the governed migration and tested |
| B42-OC-INT-01 | P2 | OC-02 and OC-03 derived the permission epoch and target independently; every real approval would fail at execution | Repaired: one shared derivation, cross-path equality tested |
| B42-OC-INT-02 | P2 | Runtime composed OC-02 but not OC-03, so the real guards and execution stage were bound nowhere | Repaired: `runtime.executor()` |
| B42-OC-RET-02 | P2 | Proposal purge could cascade-delete the binding of an in-flight execution | Repaired: purge guard, mutation caught |
| B42-OC-RET-03 | P3 | Execution ledger had no retention bound | Repaired: 90-day terminal-only purge (unscheduled) |
| B42-OC-CFG-01 | P3 | `readAppConfigFlag` uses `Boolean(value.enabled)`, so the string "false" reads as ON | Avoided: Option C uses a strict reader. The existing helper is left unchanged (`_shared/deletion/common.ts`, outside scope; P4 for other callers) |
| B42-OC-REACH-01 | P3 | `save_watchlist` reaches only direct Farfetch/KicksCrew listings; most live offers are search handoffs | Management decision: retain. Bridge returns the `use_existing_save_control` fallback |
| B42-OC-LOCK-01 | P4 | The global Watchlist table fence serializes writers across accounts; a row-first legacy writer can deadlock with it | Retained (correctness). Measured below. Needs a cross-writer lock protocol before removal |
| B42-OC-AUTH-01 | P5 | The account model is single-account (`accountId = actorId`) | Documented. A multi-account hierarchy needs a server membership read |
| B42-OC-AUTH-02 | P5 | The SQL guard is stricter than REST `assertAccountActive` for a missing profile row (fails closed) | Accepted. Only a missing profile row can be approved by OC-02 and then refused by OC-03 |
| B42-OC-COPY-01 | P6 | Bridge maps any `unauthorized` (including anonymous) to `consent_or_entitlement_required` | Cosmetic |
| B42-OC-READ-01 | P6 | The OC-02 consent and entitlement reads are not atomic | Any interleaving denies or yields a stale epoch, which is then refused. OC-03 re-reads under `FOR SHARE` (real-PostgreSQL case "committed consent withdrawal wins a real row-lock wait") |

Hostile controls covered by tests:
- offer age before proposal;
- offer expiry during confirmation (app backgrounded);
- changed price or listing after presentation, with no substitution;
- consent withdrawal and restoration;
- entitlement lapse and re-grant;
- account-state change between approval and execution;
- non-atomic authority reads;
- replay after retention cleanup;
- lost COMMIT acknowledgement (real PostgreSQL packet drop);
- lost HTTP response;
- duplicate execution;
- natural-language approval refused.

## 6. Performance (isolated GitHub Actions runner; local diagnostics, not production)

These are lab measurements, not production SLOs: PostgreSQL 17.12 container limited to 2 CPU and 1 GiB, pool max 8, 8 concurrent approved saves across 2 actors per batch.

| Batch | Success | Execution median / p95 (ms) | Sampled lock wait p95 / max (ms) | Watch-table wait p95 (ms) | No-ops |
|---|---|---|---|---|---|
| Uncontended | 8/8 | 162 / 233 | 54 / 67 | 11 | 0 |
| Legacy blocker held 150 ms | 8/8 | 298 / 356 | 201 / 209 | 161 | 0 |
| Identical Watch already present | 8/8 | 148 / 199 | 44 / 47 | 8 | 8 |

All 21 real-PostgreSQL scenarios pass. Evidence: `docs/build36/corporate-intelligence-v2/OC-04-POSTGRES-EVIDENCE-GOVERNED-MIGRATIONS.json`.

## 7. Combined certification sequence

1. Re-converge #782 with the then-current authority tip and re-run exact-head CI and the real-PostgreSQL workflow.
2. Merge #782 to the authority only when no governed deploy is waiting (authority-tip rule).
3. **Staging migrations** (single-version governed runs, read-back after each): `20261202052900`, then `20261202052906`.
4. **Governed entrypoint** (DONE in the final-integration pass, see §9). A new Edge Function, or a route in an existing one, that:
   - builds `createOptionCRuntime` with a `pg` Pool over the reserved `SUPABASE_DB_URL`;
   - mounts `confirmationHandler`;
   - binds `proposeFromElise` into the Elise turn;
   - exposes `executor()` to a service principal.

   It needs manifest, parity and authority review, and its `verify_jwt` must be decided.
5. **Staging activation:** insert `app_config` rows `{ "enabled": true, "version": 1 }` in this order: `option_c_oc02_proposals`, then `option_c_oc02_authorization`, then `option_c_oc03_execution`. Rollback is deleting the row, or any other value.
6. **Fixtures:** synthetic Staging account with a temporary K+ (vto-e2e pattern), a current AI-consent receipt and permission row, and a direct KicksCrew listing in an OC-01 card (`KICKSCREW_ENABLED` is on in both environments; Farfetch is off in Production).
7. **Production compatibility:**
   - Released binaries contain no confirmation UI, so customers are unaffected while the authorization stage is OFF.
   - The Build 42 client must ship the `clientContract.ts` screen before the stages are enabled.
8. **Production promotion:** the same migration order behind the production reviewer gate, with stages OFF; a smoke test; then stage-by-stage activation.
9. **Mobile (Build 42 manager):** confirmation screen per `clientContract.ts`:
   - show the action, item, requirements and data-change notice, approve/reject/revoke, state and expiry;
   - show completion only from OC-03 `canClaimCompletion`;
   - for `use_existing_save_control`, point to the card's existing save control.

## 8. Release declaration (this pass)

| Item | Status |
|---|---|
| Remote database migrations applied | NO |
| Option C deployed to Staging | NO |
| Option C deployed to Production | NO |
| Customer-facing Option C execution activated | NO |
| EAS build | NO |
| OTA update | NO |
| Store submission | NO |
| Existing parallel Production campaign modified | NO |

## 9. Final integration pass (2026-12-02)

Backend: #782 head after this pass (see the PR). Mobile: draft #783 (base `integration/build35-v1-convergence`).

### What was added

- **`option-c-confirmation`** is a new governed Edge Function: `verify_jwt = true`, 33 governed functions in total.
  - The channel check requires a Bearer token and the `X-KScan-Client-Capabilities: oc02-confirmation-v1` header, and refuses browser `Origin`.
  - Identity is memoized per request. Logging is metadata-only, and failure is closed with a 503.
- **Governed confirmation** (`optionCRuntime/governedConfirmation.ts`):
  - `present` and `decide` go through the OC-03 executor, so the exact Watchlist write is bound at presentation.
  - The screen renders only that bound write. Approval must echo `executionHash`.
  - After approval, and only while the execution stage is ON, the server hands off and executes. `execute` resumes after a lost response, and `status` never writes.
- **Execution principal** (`executionPrincipal.ts`): an in-process principal. A request minted by the server carries the purpose. No secret exists, and a customer request can never act as the principal.
- **Physical connections** (`livePool.ts` + `rolePinnedPool.ts`): this is the only module that holds the driver or the reserved database URL.
  - Every transaction runs `SET LOCAL ROLE service_role` after `BEGIN` and verifies it with `current_user`.
  - A privilege-inventory test pins the module and its two reachers.
- **Elise bridge in `stylechat-generate`:**
  - A capable client with live OC-01 cards, a save request (nothing else unsupported), the `proposals` stage ON and a save-mode planner that names exactly one card together produce an OC-02 proposal.
  - The model receives guidance only. The client receives `optionCProposal` (`oc02-proposal-delivery-v1`).
  - A completion claim in the reply is replaced by server copy.
- **Mobile (#783):** an inline confirmation card behind `OPTION_C_CONFIRMATION_CLIENT_V1` (default OFF). It shows "Saved" only with OC-03 evidence.

### Ledger additions

| ID | Sev | Finding | Status |
|---|---|---|---|
| B42-OC-INT-03 | P2 | The runtime composed the OC-02-only confirmation handler, which approves without creating the OC-03 binding, so every approval would end in `confirmation_required` | Repaired: the governed handler goes through the executor's present and decide |
| B42-OC-INT-04 | P2 | A turn the save-mode planner judged NOT to be a save returned the commerce decline, hijacking ordinary styling talk | Repaired: falls through to the unchanged path; regression test |
| B42-OC-ERR-01 | P4 | The OC-03 coordinator collapses OC-02 error codes to `authorization_invalid` (409) | Recorded. The client shows generic "expired or handled" copy |
| B42-OC-DB-01 | P5 | The login's membership in `service_role` and the TLS mode on the reserved URL are proven only on real PostgreSQL 17, not on the managed host | Verify at the first Staging call. A failure is closed (`execution_role_unverified`) |
| B42-OC-LEGACY-01 | P6 | The OC-02-only `confirmationHandler.ts` is retained but no longer composed | Cleanup candidate |
| B42-OC-REPLAY-01 | P6 | Replaying `decide` after the approval was consumed returns 409 | By design. The client resumes with `execute` (same operation id) |

### Evidence

- **Real PostgreSQL 17.12** (isolated Actions workflow `option-c-real-postgres.yml`): 23/23. This adds two scenarios:
  - **Role-pinned pool:** a privileged login runs as `service_role` inside each transaction and is never leaked. Ledger and audit DELETE, audit UPDATE and DDL are denied with 42501.
  - **Governed confirmation over the pinned pool:** executes once, the written row equals the displayed title, and resume is idempotent with status 200. With execution OFF, approval is refused with 404 and nothing is written.
- **Deno:**
  - stylechat-generate: 499 at the bridge checkpoint, plus the INT-04 regression test.
  - Shared Option C and entrypoint: 513/513.
  - Privilege inventory: 20/20.
- **Node:** PGlite governed confirmation 11/11; OC-03 14/14.
- **Mobile:** 3157 pass, 0 fail across every affected suite; `tsc` clean.

### Remaining (in order)

1. Exact-head CI on #782. Owner approval in chat, then merge to the authority (authority-tip rule).
2. Staging migrations `20261202052900`, then `20261202052906`, each with a read-back.
3. Staging deploy of `option-c-confirmation` and `stylechat-generate`.
4. Synthetic-account activation and live hostile certification. Then roll the stages back to OFF.
5. Production promotion package (private) and the Build 42 manager handoff.
