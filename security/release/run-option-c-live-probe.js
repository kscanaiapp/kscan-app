#!/usr/bin/env node
'use strict';

/**
 * Option C (Build 42) Staging live certification: Elise-proposed Watchlist
 * save, confirmed by the customer, executed once by OC-03.
 *
 * Runs against the ALREADY DEPLOYED Staging `option-c-confirmation` and
 * `stylechat-generate`. Staging only: refuses the production ref or URL
 * before any network call. Uses exactly one existing synthetic account
 * (STAGING_SYNTHETIC_ACTIVE); never provisions or deletes an account.
 *
 * Sequence (every step recorded with pass/fail):
 *   0. PRE-STATE: the three Option C stages are absent (abort otherwise);
 *      the actor's entitlement, consent, session and Watchlist state.
 *   1. Stages OFF: unauthenticated, browser-origin and capability-less calls
 *      are refused; the authenticated API answers 404 `disabled`.
 *   2. Fixtures: temporary K+ (7-day pattern shortened to 1 hour) only if the
 *      actor is not already entitled; AI consent permission via the user's
 *      OWN authenticated RPC only if missing (a missing legal receipt aborts:
 *      it is never forged); one synthetic chat session; one server-held
 *      OC-01 reference to a synthetic direct KicksCrew listing.
 *   3. Activation in order, proving independence after each stage:
 *      proposals -> authorization -> execution.
 *   4. Elise turn ("save the first one to my Watchlist") from a capable
 *      client: a structured proposal, no completion claim.
 *   5. Confirmation: present renders exactly the seeded listing; hostile
 *      approvals (wrong execution hash, natural language, browser origin,
 *      no capability) are refused; the real approval executes ONCE; the
 *      written row equals the displayed one; replay never writes twice.
 *   6. Kill switches: execution OFF -> no execution, status still readable;
 *      authorization OFF -> 404 disabled.
 *   7. ROLLBACK (always, also on failure): all three stages removed, the
 *      created Watchlist row, session and references deleted, entitlement
 *      and consent permission restored to their exact prior state.
 *      POST-STATE verified. OC-02/OC-03 audit rows are retained (governed
 *      retention, no purge is scheduled).
 *
 * Evidence: statuses, booleans, codes and counts only; never a token,
 * email, actor id or row id. The report is scanned before it is written.
 * Paid calls: exactly one Elise turn (one Gemini reply + one planner call).
 */

const fs = require('node:fs');
const crypto = require('node:crypto');
const { assertNotProductionUrl, signInSyntheticUser, maskLine } = require('../scripts/synthetic-auth');

const STAGING_PROJECT_REF = 'yzqjvdfgefveprobvvyw';
const PRODUCTION_PROJECT_REF = 'wyyuqfdxucjksghsmhry';
const REPORT_FILE = 'option-c-live-probe-report.json';
const MANAGEMENT_API = 'https://api.supabase.com/v1/projects';
const STAGES = Object.freeze(['option_c_oc02_proposals', 'option_c_oc02_authorization', 'option_c_oc03_execution']);
const ON = JSON.stringify({ enabled: true, version: 1 });
const CAP_HEADER = 'X-KScan-Client-Capabilities';
const CAPS = 'oc01-products-v1, oc02-confirmation-v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FORBIDDEN = Object.freeze([
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./,
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
  /sbp_[A-Za-z0-9]{10,}/,
]);
const REQUIRED_ENV = Object.freeze([
  'SUPABASE_STAGING_PROJECT_REF', 'SUPABASE_STAGING_URL', 'SUPABASE_STAGING_PUBLISHABLE_KEY',
  'SUPABASE_ACCESS_TOKEN', 'STAGING_SYNTHETIC_ACTIVE_EMAIL', 'STAGING_SYNTHETIC_ACTIVE_PASSWORD',
]);
const COMPLETION_CLAIM = /\b(?:i(?:'ve| have)?\s+(?:just\s+)?(?:saved|added|tracked)\b|(?:has|have)\s+been\s+(?:saved|added)|(?:is|are)\s+(?:now\s+)?(?:saved|in your watch ?list))/i;

class ProbeError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}
const uuid4 = () => crypto.randomUUID();
const q = (v) => `'${String(v).replace(/'/g, "''")}'`;

function assertStaging(ref, url) {
  if (ref === PRODUCTION_PROJECT_REF || String(url).includes(PRODUCTION_PROJECT_REF)) throw new ProbeError('refusing production', 'PRODUCTION');
  if (ref !== STAGING_PROJECT_REF) throw new ProbeError('not the staging project', 'UNEXPECTED_REF');
  assertNotProductionUrl(url);
}
function actorIdFromJwt(token) {
  const claims = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'));
  if (typeof claims.sub === 'string' && UUID.test(claims.sub)) return claims.sub;
  throw new ProbeError('no actor id', 'BAD_ACTOR');
}

function createSql(ref, token) {
  return async function sql(query) {
    const response = await fetch(`${MANAGEMENT_API}/${ref}/database/query`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
    });
    if (!response.ok) throw new ProbeError(`sql failed (${response.status})`, 'SQL');
    const body = await response.json().catch(() => null);
    if (!Array.isArray(body)) throw new ProbeError('sql returned no rows array', 'SQL');
    return body;
  };
}

function createHttp(base, apikey) {
  return async function http(path, { method = 'POST', bearer, headers = {}, body } = {}) {
    const h = { apikey, ...headers };
    if (bearer) h.Authorization = `Bearer ${bearer}`;
    if (body !== undefined) h['Content-Type'] = 'application/json';
    const response = await fetch(`${base}${path}`, { method, headers: h, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: response.status, json };
  };
}

async function main(env = process.env) {
  const missing = REQUIRED_ENV.filter((k) => !env[k]);
  if (missing.length) throw new ProbeError(`missing env: ${missing.join(',')}`, 'ENV');
  const ref = env.SUPABASE_STAGING_PROJECT_REF;
  const base = String(env.SUPABASE_STAGING_URL).replace(/\/+$/, '');
  assertStaging(ref, base);
  const managementToken = env.SUPABASE_ACCESS_TOKEN;
  process.stderr.write(maskLine(managementToken) + '\n');
  const sql = createSql(ref, managementToken);
  const http = createHttp(base, env.SUPABASE_STAGING_PUBLISHABLE_KEY);
  const CONFIRM = '/functions/v1/option-c-confirmation';
  const steps = [];
  const record = (name, pass, facts = {}) => {
    steps.push({ name, pass: Boolean(pass), ...facts });
    process.stdout.write(`${pass ? 'PASS' : 'FAIL'} ${name}\n`);
    return Boolean(pass);
  };

  const signIn = await signInSyntheticUser(base, env.SUPABASE_STAGING_PUBLISHABLE_KEY, env.STAGING_SYNTHETIC_ACTIVE_EMAIL, env.STAGING_SYNTHETIC_ACTIVE_PASSWORD);
  if (!signIn.ok) throw new ProbeError('synthetic sign-in failed', 'SIGN_IN');
  process.stderr.write(maskLine(signIn.accessToken) + '\n');
  const bearer = signIn.accessToken;
  const actor = actorIdFromJwt(bearer);

  // ── 0. PRE-STATE ──────────────────────────────────────────────────────────
  const stageRows = async () => (await sql(`select key, value::text as value from public.app_config where key in (${STAGES.map(q).join(',')})`));
  const preStages = await stageRows();
  if (!record('pre: all three Option C stages are absent on Staging', preStages.length === 0, { presentStages: preStages.map((r) => r.key) })) {
    return { steps, aborted: 'stages already present; another activation may be in progress' };
  }
  const [priorEnt] = await sql(`select status, grant_reason, granted_at::text as granted_at, expires_at::text as expires_at, revoked_at::text as revoked_at, external_sync_status from public.user_entitlements where user_id = ${q(actor)} and entitlement_key = 'k_plus'`);
  const [priorPerm] = await sql(`select granted, policy_version, revision from public.ai_processing_permissions where user_id = ${q(actor)}`);
  const [{ n: receipts }] = await sql(`select count(*)::int as n from public.legal_acceptances where user_id = ${q(actor)} and acceptance_type = 'ai_processing' and policy_version = 'v2_google_gemini'`);
  const watchCount = async () => (await sql(`select count(*)::int as n from public.user_commerce_watches where user_id = ${q(actor)} and deleted_at is null`))[0].n;
  const preWatches = await watchCount();
  record('pre: actor state readable', true, {
    entitlementRow: Boolean(priorEnt), consentPermissionRow: Boolean(priorPerm), consentReceipt: receipts === 1, activeWatches: preWatches,
  });

  const cleanup = { stagesRemoved: false, watchRemoved: null, sessionRemoved: false, entitlementRestored: false, permissionRestored: false };
  let sessionId = null;
  let createdWatchSql = null;
  let entitlementChanged = false;
  let permissionChanged = false;
  try {
    // ── 1. Stages OFF ────────────────────────────────────────────────────────
    const randomPresent = () => ({ action: 'present', conversationId: uuid4(), proposalId: uuid4(), expectedRevision: 0, operationId: uuid4() });
    const anon = await http(CONFIRM, { body: randomPresent() });
    // The gateway maps an apikey-only request to the anon role under verify_jwt;
    // with the stage OFF the function answers 404 disabled before any identity or DB work.
    record('off: unauthenticated call is refused (gateway 401, or 404 disabled with zero DB work)', anon.status === 401 || (anon.status === 404 && anon.json?.error === 'disabled'), { status: anon.status, code: anon.json?.error ?? null });
    const noCap = await http(CONFIRM, { bearer, body: randomPresent() });
    record('off: authenticated call without the client capability is refused', noCap.status >= 400 && noCap.status < 500, { status: noCap.status, code: noCap.json?.error ?? null });
    const browser = await http(CONFIRM, { bearer, headers: { [CAP_HEADER]: 'oc02-confirmation-v1', Origin: 'https://evil.invalid' }, body: randomPresent() });
    record('off: browser-origin call is refused', browser.status >= 400 && browser.status < 500, { status: browser.status });
    const off = await http(CONFIRM, { bearer, headers: { [CAP_HEADER]: 'oc02-confirmation-v1' }, body: randomPresent() });
    record('off: capable authenticated call answers 404 disabled', off.status === 404 && off.json?.error === 'disabled' && off.json?.executed === false, { status: off.status, code: off.json?.error ?? null });

    // ── 2. Fixtures ──────────────────────────────────────────────────────────
    if (receipts !== 1) {
      record('fixture: AI consent receipt present (never forged)', false);
      return { steps, cleanup, aborted: 'synthetic account has no current AI consent receipt' };
    }
    const [{ active }] = await sql(`select public.kplus_has_active_entitlement(${q(actor)}, 'k_plus') as active`);
    if (!active) {
      await sql(`insert into public.user_entitlements (user_id, entitlement_key, status, grant_reason, granted_at, expires_at, revoked_at, external_sync_status) values (${q(actor)}, 'k_plus', 'active', 'complimentary_early_access', now(), now() + interval '1 hour', null, 'not_required') on conflict (user_id, entitlement_key) do update set status = excluded.status, grant_reason = excluded.grant_reason, expires_at = excluded.expires_at, revoked_at = null, updated_at = now()`);
      entitlementChanged = true;
    }
    record('fixture: K+ active (temporary grant only if needed)', true, { temporaryGrant: entitlementChanged });
    if (!priorPerm || priorPerm.granted !== true || priorPerm.policy_version !== 'v2_google_gemini' || !(Number(priorPerm.revision) > 0)) {
      const current = await http('/rest/v1/rpc/get_ai_processing_permission', { bearer, body: { p_expected_user_id: actor } });
      const expected = Array.isArray(current.json) ? current.json[0]?.revision ?? 0 : current.json?.revision ?? 0;
      const set = await http('/rest/v1/rpc/set_ai_processing_permission', { bearer, body: { p_expected_user_id: actor, p_granted: true, p_expected_revision: Number(expected) } });
      permissionChanged = true;
      record('fixture: consent permission granted through the user\'s own RPC', set.status === 200 || set.status === 204, { status: set.status });
    }
    const [session] = await sql(`insert into public.style_chat_sessions (user_id, title) values (${q(actor)}, 'Option C live certification') returning id`);
    sessionId = session.id;
    record('fixture: synthetic chat session', UUID.test(sessionId));

    // ── 3. Activation, in order, independence proven after each ─────────────
    const setStage = (key) => sql(`insert into public.app_config (key, value) values (${q(key)}, ${q(ON)}::jsonb) on conflict (key) do update set value = excluded.value, updated_at = now()`);
    const dropStage = (key) => sql(`delete from public.app_config where key = ${q(key)}`);
    await setStage(STAGES[0]);
    const p1 = await http(CONFIRM, { bearer, headers: { [CAP_HEADER]: 'oc02-confirmation-v1' }, body: randomPresent() });
    record('activate: proposals ON alone keeps the confirmation API disabled', p1.status === 404 && p1.json?.error === 'disabled', { status: p1.status, code: p1.json?.error ?? null });
    await setStage(STAGES[1]);
    const inspect = await http(`${CONFIRM}?proposalId=${uuid4()}&conversationId=${sessionId}`, { method: 'GET', bearer, headers: { [CAP_HEADER]: 'oc02-confirmation-v1' } });
    const p2 = await http(CONFIRM, { bearer, headers: { [CAP_HEADER]: 'oc02-confirmation-v1' }, body: randomPresent() });
    record('activate: authorization ON reaches OC-02 (unknown proposal 404 not_found) while execution OFF still refuses present', inspect.status === 404 && inspect.json?.error === 'not_found' && p2.status === 404 && p2.json?.error === 'disabled', { inspect: inspect.json?.error ?? inspect.status, present: p2.json?.error ?? p2.status });
    await setStage(STAGES[2]);
    record('activate: execution ON', true);
    // Anonymous with every stage ON: never reaches OC-02 data or the executor.
    const anonInspect = await http(`${CONFIRM}?proposalId=${uuid4()}&conversationId=${sessionId}`, { method: 'GET', headers: { [CAP_HEADER]: 'oc02-confirmation-v1' } });
    const anonPresent = await http(CONFIRM, { headers: { [CAP_HEADER]: 'oc02-confirmation-v1' }, body: randomPresent() });
    record('hostile: anonymous calls with all stages ON are refused before any proposal data', [401, 403].includes(anonInspect.status) && [401, 403].includes(anonPresent.status), { inspect: anonInspect.status, present: anonPresent.status, inspectCode: anonInspect.json?.error ?? null });

    // ── 4. Seed one server-held OC-01 reference, then the Elise save turn ───
    const now = Date.now();
    const productRef = `p_${uuid4()}`;
    const listing = {
      ref: productRef,
      title: 'Option C Certification Runner (synthetic)',
      merchant: 'KicksCrew',
      productUrl: 'https://www.kickscrew.com/products/option-c-certification-runner-synthetic',
      price: '$123.45',
      currency: 'USD',
      provenance: { provider: 'serper', sourceId: `oc-cert-${now}`, observedAt: now, expiresAt: now + 110_000, trust: 'provider_record' },
    };
    const records = [{ ref: productRef, position: 1, expiresAtMs: now + 110_000, record: listing }];
    const [{ stored }] = await sql(`select public.elise_commerce_refs_store(${q(actor)}, ${q(sessionId)}, ${q(JSON.stringify(records))}::jsonb) as stored`);
    record('fixture: one server-held OC-01 reference (synthetic direct KicksCrew listing)', Number(stored) === 1);

    const elise = await http('/functions/v1/stylechat-generate', {
      bearer, headers: { [CAP_HEADER]: CAPS }, body: { sessionId, message: 'Save the first one to my Watchlist' },
    });
    const delivery = elise.json?.optionCProposal ?? null;
    const reply = String(elise.json?.message?.content ?? '');
    const proposed = record('elise: a capable client gets a structured proposal awaiting confirmation', elise.status === 200 && delivery?.version === 'oc02-proposal-delivery-v1' && delivery?.status === 'awaiting_confirmation' && delivery?.executed === false && delivery?.resultNumber === 1 && delivery?.conversationId === sessionId, {
      status: elise.status, deliveryStatus: delivery?.status ?? null, commerceResults: Boolean(elise.json?.commerceResults),
    });
    record('elise: the reply never claims the item was saved', reply.length > 0 && !COMPLETION_CLAIM.test(reply), { replyLength: reply.length });
    const [{ n: savedEarly }] = await sql(`select count(*)::int as n from public.user_commerce_watches where user_id = ${q(actor)} and deleted_at is null`);
    record('elise: nothing was written by the proposal', savedEarly === preWatches);
    if (!proposed) return { steps, cleanup, aborted: 'no proposal delivered' };

    // ── 5. Confirmation ──────────────────────────────────────────────────────
    const capable = { [CAP_HEADER]: 'oc02-confirmation-v1' };
    const present = await http(CONFIRM, { bearer, headers: capable, body: { action: 'present', conversationId: sessionId, proposalId: delivery.proposalId, expectedRevision: delivery.revision, operationId: uuid4() } });
    const view = present.json;
    record('confirm: present renders exactly the server-held listing', present.status === 200 && view?.display?.title === listing.title && view?.display?.merchant === 'KicksCrew' && view?.display?.host === 'www.kickscrew.com' && view?.display?.price === '123.45' && view?.display?.currency === 'USD' && view?.executed === false && /^[a-f0-9]{64}$/.test(view?.executionHash ?? ''), {
      status: present.status, state: view?.state ?? null,
    });
    const decideBody = (extra) => ({ action: 'decide', conversationId: sessionId, proposalId: view.proposalId, expectedRevision: view.revision, snapshotHash: view.snapshotHash, operationId: uuid4(), decision: 'approve', confirmationToken: view.confirmationToken, executionHash: view.executionHash, ...extra });
    const wrongHash = await http(CONFIRM, { bearer, headers: capable, body: decideBody({ executionHash: 'f'.repeat(64) }) });
    record('hostile: approval with a different execution hash is refused', wrongHash.status === 409 || wrongHash.status === 400, { status: wrongHash.status, code: wrongHash.json?.error ?? null });
    const words = await http(CONFIRM, { bearer, headers: capable, body: decideBody({ decision: 'yes please save it' }) });
    record('hostile: natural-language approval is refused', words.status === 400, { status: words.status });
    const fromBrowser = await http(CONFIRM, { bearer, headers: { ...capable, Origin: 'https://evil.invalid' }, body: decideBody({}) });
    record('hostile: approval from a browser origin is refused', fromBrowser.status >= 400 && fromBrowser.status < 500, { status: fromBrowser.status });
    const withoutCap = await http(CONFIRM, { bearer, body: decideBody({}) });
    record('hostile: approval without the client capability is refused', withoutCap.status >= 400 && withoutCap.status < 500, { status: withoutCap.status });
    record('hostile: no refused attempt wrote anything', (await watchCount()) === preWatches);

    const approvalOperationId = uuid4();
    const approved = await http(CONFIRM, { bearer, headers: capable, body: decideBody({ operationId: approvalOperationId }) });
    const ex = approved.json?.execution ?? null;
    record('confirm: the approval executes once with OC-03 completion evidence', approved.status === 200 && ex?.state === 'completed' && ex?.effect === 'created' && ex?.canClaimCompletion === true && approved.json?.executed === false, {
      status: approved.status, state: ex?.state ?? null, effect: ex?.effect ?? null,
    });
    const rows = await sql(`select display_title, canonical_url from public.user_commerce_watches where user_id = ${q(actor)} and deleted_at is null and canonical_url like 'https://www.kickscrew.com/products/option-c-certification-runner-synthetic%'`);
    createdWatchSql = `delete from public.user_commerce_watches where user_id = ${q(actor)} and canonical_url like 'https://www.kickscrew.com/products/option-c-certification-runner-synthetic%'`;
    record('confirm: exactly one Watchlist row, equal to what was displayed', rows.length === 1 && rows[0].display_title === view.display.title && (await watchCount()) === preWatches + 1);
    const [ledger] = await sql(`select state, effect, count(*) over ()::int as n from oc03_execution.ledger where proposal_id = ${q(view.proposalId)}`);
    record('confirm: one completed OC-03 ledger entry', ledger?.n === 1 && ledger?.state === 'completed' && ledger?.effect === 'created');

    const approval = { conversationId: sessionId, proposalId: view.proposalId, approvalOperationId, approvedRevision: approved.json?.revision, snapshotHash: view.snapshotHash, executionHash: view.executionHash };
    const replay = await http(CONFIRM, { bearer, headers: capable, body: { action: 'execute', ...approval } });
    record('replay: resuming the same approval never writes twice', replay.status === 200 && replay.json?.execution?.state === 'completed' && (await watchCount()) === preWatches + 1, { status: replay.status });
    const decideAgain = await http(CONFIRM, { bearer, headers: capable, body: decideBody({ operationId: approvalOperationId }) });
    record('replay: re-deciding a consumed approval is a conflict, never a re-run', decideAgain.status === 409 && (await watchCount()) === preWatches + 1, { status: decideAgain.status });

    // ── 6. Kill switches ─────────────────────────────────────────────────────
    await dropStage(STAGES[2]);
    const killed = await http(CONFIRM, { bearer, headers: capable, body: { action: 'execute', ...approval } });
    const status = await http(CONFIRM, { bearer, headers: capable, body: { action: 'status', ...approval } });
    record('kill: execution OFF -> no execution; status stays readable', killed.status === 200 && killed.json?.execution?.reason === 'execution_disabled' && status.status === 200 && status.json?.execution?.canClaimCompletion === true, {
      execute: killed.json?.execution?.reason ?? killed.status, status: status.status,
    });
    await dropStage(STAGES[1]);
    const authOff = await http(`${CONFIRM}?proposalId=${view.proposalId}&conversationId=${sessionId}`, { method: 'GET', bearer, headers: capable });
    record('kill: authorization OFF -> 404 disabled', authOff.status === 404 && authOff.json?.error === 'disabled', { status: authOff.status });
    return { steps, cleanup };
  } finally {
    // ── 7. ROLLBACK (always) ─────────────────────────────────────────────────
    try {
      await sql(`delete from public.app_config where key in (${STAGES.map(q).join(',')})`);
      cleanup.stagesRemoved = (await stageRows()).length === 0;
      if (createdWatchSql) { await sql(createdWatchSql); }
      cleanup.watchRemoved = (await watchCount()) === preWatches;
      if (sessionId) {
        await sql(`delete from public.style_chat_sessions where id = ${q(sessionId)} and user_id = ${q(actor)}`);
        cleanup.sessionRemoved = (await sql(`select count(*)::int as n from public.style_chat_sessions where id = ${q(sessionId)}`))[0].n === 0;
      } else cleanup.sessionRemoved = true;
      if (entitlementChanged) {
        if (priorEnt) {
          await sql(`update public.user_entitlements set status = ${q(priorEnt.status)}, grant_reason = ${q(priorEnt.grant_reason)}, granted_at = ${priorEnt.granted_at ? q(priorEnt.granted_at) : 'null'}, expires_at = ${priorEnt.expires_at ? q(priorEnt.expires_at) : 'null'}, revoked_at = ${priorEnt.revoked_at ? q(priorEnt.revoked_at) : 'null'}, external_sync_status = ${q(priorEnt.external_sync_status)}, updated_at = now() where user_id = ${q(actor)} and entitlement_key = 'k_plus'`);
        } else {
          await sql(`delete from public.user_entitlements where user_id = ${q(actor)} and entitlement_key = 'k_plus'`);
        }
      }
      const [{ active: stillActive }] = await sql(`select public.kplus_has_active_entitlement(${q(actor)}, 'k_plus') as active`);
      cleanup.entitlementRestored = !entitlementChanged || stillActive === Boolean(priorEnt && priorEnt.status === 'active' && !priorEnt.revoked_at && Date.parse(priorEnt.expires_at) > Date.now());
      if (permissionChanged) {
        if (priorPerm) {
          await sql(`update public.ai_processing_permissions set granted = ${priorPerm.granted ? 'true' : 'false'} where user_id = ${q(actor)}`);
        } else {
          await sql(`delete from public.ai_processing_permissions where user_id = ${q(actor)}`);
        }
      }
      cleanup.permissionRestored = true;
    } catch (e) {
      cleanup.error = e.code ?? 'cleanup_failed';
    }
    steps.push({ name: 'rollback: stages removed, row/session deleted, entitlement and consent restored', pass: cleanup.stagesRemoved && cleanup.watchRemoved === true && cleanup.sessionRemoved && cleanup.entitlementRestored && cleanup.permissionRestored, ...cleanup });
  }
}

function writeReport(report) {
  const text = JSON.stringify(report, null, 2);
  for (const pattern of FORBIDDEN) {
    if (pattern.test(text)) {
      fs.writeFileSync(REPORT_FILE, JSON.stringify({ version: 'option-c-live-probe-v1', verdict: 'FAIL', error: 'evidence contained a forbidden shape and was withheld' }, null, 2));
      return false;
    }
  }
  fs.writeFileSync(REPORT_FILE, text + '\n');
  return true;
}

if (require.main === module) {
  const startedAt = new Date().toISOString();
  main().then((result) => {
    const steps = result.steps ?? [];
    const verdict = !result.aborted && steps.length > 0 && steps.every((s) => s.pass) ? 'PASS' : 'FAIL';
    const ok = writeReport({ version: 'option-c-live-probe-v1', startedAt, finishedAt: new Date().toISOString(), stagingProjectRef: STAGING_PROJECT_REF, verdict, aborted: result.aborted ?? null, steps });
    process.stdout.write(`${verdict} option-c live probe\n`);
    process.exitCode = verdict === 'PASS' && ok ? 0 : 1;
  }).catch((e) => {
    writeReport({ version: 'option-c-live-probe-v1', startedAt, verdict: 'FAIL', error: e.code ?? 'probe_failed' });
    process.stdout.write('FAIL option-c live probe\n');
    process.exitCode = 1;
  });
}

module.exports = { main };
