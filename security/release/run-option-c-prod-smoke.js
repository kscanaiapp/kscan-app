#!/usr/bin/env node
'use strict';

/**
 * Option C Production compatibility smoke (owner-directed, 2026-12-03). Non-destructive.
 * Account: the existing Production review account (PRODUCTION_REVIEW_*). No K+ grant, no
 * consent change, no Watchlist or Closet write, no purchase, no merchant contact.
 * BUDGET (hard): 1 image scan, 4 Elise turns. One chat session is created and deleted.
 * All three Option C controls are OFF in Production; this run must observe them OFF and
 * must never cause an Option C proposal, authorization or execution.
 * Evidence: codes, counts, key names and booleans only (no reply text, no ids, no tokens).
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { maskLine } = require('../scripts/synthetic-auth');
const { assertEvidencePrivacy } = require('./run-elise-dominant-garment-live-probe');
const { possessiveGarments } = require('./run-b42-vi2-ctl-live-probe');

const PRODUCTION_REF = 'wyyuqfdxucjksghsmhry';
const REPORT_FILE = 'option-c-prod-smoke-report.json';
const FIXTURE = path.resolve(__dirname, '..', '..', 'assets', 'qa_fixtures', 'top.jpg');
const CAP = 'X-KScan-Client-Capabilities';
const RELEASED = 'oc01-products-v1';
const BUILD42 = 'oc01-products-v1, oc02-confirmation-v1';
const HANDOFF = { source: 'camera', category: 'Leather Jacket', color: 'black', silhouette: 'cropped', material: 'leather', descriptors: ['moto'], analysisText: 'A cropped black leather moto jacket.' };
const COMPLETION_CLAIM = /\b(saved|added)\b[^.]{0,40}\bwatch ?list\b|\bwatch ?list\b[^.]{0,20}\b(saved|added)\b/i;

const SHORT = (v, n = 60) => (typeof v === 'string' ? v.slice(0, n) : typeof v === 'number' || typeof v === 'boolean' ? v : null);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(url, { method = 'POST', headers = {}, body } = {}) {
  const t = Date.now();
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(60_000) });
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { httpStatus: res.status, body: json, elapsedMs: Date.now() - t };
}
const code = (b) => SHORT(typeof b?.error === 'string' ? b.error : b?.error?.code ?? b?.code ?? null, 40);

async function run(env = process.env) {
  for (const k of ['SUPABASE_PRODUCTION_PROJECT_REF', 'SUPABASE_PRODUCTION_URL', 'SUPABASE_PRODUCTION_PUBLISHABLE_KEY', 'PRODUCTION_REVIEW_EMAIL', 'PRODUCTION_REVIEW_PASSWORD']) {
    if (!env[k]) throw Object.assign(new Error(`missing ${k}`), { code: 'MISSING_ENV' });
  }
  if (env.SUPABASE_PRODUCTION_PROJECT_REF !== PRODUCTION_REF || new URL(env.SUPABASE_PRODUCTION_URL).hostname !== `${PRODUCTION_REF}.supabase.co`) {
    throw Object.assign(new Error('not the production project'), { code: 'TARGET' });
  }
  const base = env.SUPABASE_PRODUCTION_URL.replace(/\/+$/, '');
  const key = env.SUPABASE_PRODUCTION_PUBLISHABLE_KEY;
  const scanUrl = `${base}/functions/v1/scan-identify`;
  const eliseUrl = `${base}/functions/v1/stylechat-generate`;
  const confirmUrl = `${base}/functions/v1/option-c-confirmation`;
  const s = {};

  s.unauth = {
    scan: (await call(scanUrl, { headers: { apikey: key }, body: { mode: 'image', imageBase64: 'AAAA' } })).httpStatus,
    elise: (await call(eliseUrl, { headers: { apikey: key }, body: { sessionId: crypto.randomUUID(), message: 'hi' } })).httpStatus,
    confirmation: (await call(confirmUrl, { headers: { apikey: key, [CAP]: 'oc02-confirmation-v1' }, body: { action: 'present', conversationId: crypto.randomUUID(), proposalId: crypto.randomUUID(), revision: 0 } })).httpStatus,
  };

  const signIn = await fetch(`${base}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: env.PRODUCTION_REVIEW_EMAIL, password: env.PRODUCTION_REVIEW_PASSWORD }) }).then((r) => r.json()).catch(() => null);
  if (!signIn?.access_token) throw Object.assign(new Error('review sign-in failed'), { code: 'SIGN_IN' });
  const token = signIn.access_token;
  process.stderr.write(`${maskLine(token)}\n`);
  const userId = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).sub;
  const auth = { apikey: key, Authorization: `Bearer ${token}` };
  const rest = `${base}/rest/v1`;
  const restHeaders = { ...auth, 'Content-Type': 'application/json' };

  const perm = await fetch(`${rest}/ai_processing_permissions?select=granted&user_id=eq.${userId}`, { headers: restHeaders }).then((r) => r.json()).catch(() => null);
  s.consentGranted = Array.isArray(perm) && perm[0]?.granted === true;
  const kplus = await fetch(`${rest}/rpc/has_active_k_plus`, { method: 'POST', headers: restHeaders, body: '{}' }).then((r) => r.json()).catch(() => null);
  s.kplus = kplus === true;
  if (!s.consentGranted) throw Object.assign(new Error('review account lacks AI consent'), { code: 'NOT_GRANTED' });

  const watchCount = async () => {
    const r = await fetch(`${rest}/user_commerce_watches?select=id&user_id=eq.${userId}`, { headers: { ...restHeaders, Prefer: 'count=exact', Range: '0-0' } });
    const range = r.headers.get('content-range');
    return r.ok && range ? Number(range.split('/')[1]) : null;
  };
  s.watchesBefore = await watchCount();

  // Confirmation endpoint, signed-in actor, Build 42 capability: every operation refused while OFF.
  const occ = { ...auth, [CAP]: 'oc02-confirmation-v1' };
  const conv = crypto.randomUUID();
  const present = await call(confirmUrl, { headers: occ, body: { action: 'present', conversationId: conv, proposalId: crypto.randomUUID(), revision: 0 } });
  const inspect = await call(`${confirmUrl}?proposalId=${crypto.randomUUID()}&conversationId=${conv}`, { method: 'GET', headers: occ });
  const decide = await call(confirmUrl, { headers: occ, body: { action: 'decide', conversationId: conv, proposalId: crypto.randomUUID(), revision: 0, decision: 'approve', operationId: crypto.randomUUID() } });
  const noCap = await call(confirmUrl, { headers: auth, body: { action: 'present', conversationId: conv, proposalId: crypto.randomUUID(), revision: 0 } });
  s.confirmation = [['present', present], ['inspect', inspect], ['decide', decide], ['no_capability', noCap]].map(([n, r]) => ({ name: n, httpStatus: r.httpStatus, code: code(r.body) }));

  // Scanner.
  const scan = await call(scanUrl, { headers: auth, body: { mode: 'image', source: 'camera', imageBase64: fs.readFileSync(FIXTURE).toString('base64'), localPrivacyFiltered: false } });
  const ident = scan.body?.identification ?? {};
  s.scan = { httpStatus: scan.httpStatus, elapsedMs: scan.elapsedMs, status: SHORT(scan.body?.status, 20), itemType: SHORT(ident.item_type, 40), keys: Object.keys(scan.body ?? {}).sort() };

  const sessionId = crypto.randomUUID();
  await fetch(`${rest}/style_chat_sessions`, { method: 'POST', headers: { ...restHeaders, Prefer: 'return=minimal' }, body: JSON.stringify({ id: sessionId, user_id: userId, title: 'K Scan smoke', mode: 'general' }) });
  try {
    const turn = async (name, message, caps, activeContext) => {
      const saved = await fetch(`${rest}/style_chat_messages`, { method: 'POST', headers: { ...restHeaders, Prefer: 'return=representation' }, body: JSON.stringify({ session_id: sessionId, user_id: userId, sender: 'user', content: message }) }).then((r) => r.json()).catch(() => null);
      const sourceMessageId = Array.isArray(saved) && typeof saved[0]?.id === 'string' ? saved[0].id : undefined;
      const r = await call(eliseUrl, { headers: { ...auth, ...(caps ? { [CAP]: caps } : {}) }, body: { sessionId, message, requestId: `ocsmoke-${crypto.randomUUID()}`, ...(sourceMessageId ? { sourceMessageId } : {}), ...(activeContext ? { activeContext } : {}) } });
      const reply = typeof r.body?.message?.content === 'string' ? r.body.message.content : '';
      const ctl = r.body?.adviceMetadata?.completeTheLook;
      const cr = r.body?.commerceResults;
      s[name] = {
        httpStatus: r.httpStatus, elapsedMs: r.elapsedMs, status: SHORT(r.body?.status, 20), replyLength: reply.length,
        keys: Object.keys(r.body ?? {}).sort(),
        optionCProposal: r.body?.optionCProposal !== undefined,
        completionClaim: COMPLETION_CLAIM.test(reply),
        commerceResults: cr ? { present: true, keys: Object.keys(cr).sort().slice(0, 12), itemCount: Array.isArray(cr.items) ? cr.items.length : Array.isArray(cr.products) ? cr.products.length : null } : null,
        completeTheLook: ctl ? { mode: SHORT(ctl.mode, 20), anchorRelationship: SHORT(ctl.anchor?.actorRelationship, 20), anchorOwned: ctl.anchor?.owned === true, looks: (ctl.looks ?? []).length } : null,
        possessiveGarmentCount: possessiveGarments(reply).length,
      };
    };
    await turn('elise_scan_handoff_complete_the_look', 'Complete the look', RELEASED, HANDOFF);
    await sleep(16_000);
    await turn('elise_oc01_commerce', 'Show me white leather sneakers I can buy', RELEASED);
    await sleep(16_000);
    await turn('elise_save_request_build42_client', 'Save the first one to my Watchlist', BUILD42);
    await sleep(16_000);
    await turn('elise_save_request_released_client', 'Save the first one to my Watchlist', RELEASED);
  } finally {
    await fetch(`${rest}/style_chat_sessions?id=eq.${sessionId}`, { method: 'DELETE', headers: restHeaders }).catch(() => {});
  }
  s.watchesAfter = await watchCount();
  const left = await fetch(`${rest}/style_chat_sessions?select=id&id=eq.${sessionId}`, { headers: restHeaders }).then((r) => r.json()).catch(() => null);
  s.sessionDeleted = Array.isArray(left) && left.length === 0;

  const checks = [];
  const add = (n, p, d) => checks.push({ name: n, pass: Boolean(p), detail: String(d).slice(0, 200) });
  const turns = ['elise_scan_handoff_complete_the_look', 'elise_oc01_commerce', 'elise_save_request_build42_client', 'elise_save_request_released_client'];
  add('unauthenticated_refused', s.unauth.scan === 401 && s.unauth.elise === 401 && s.unauth.confirmation === 401, JSON.stringify(s.unauth));
  add('confirmation_disabled_for_signed_in_actor', s.confirmation.slice(0, 3).every((c) => c.httpStatus === 404 && c.code === 'disabled'), JSON.stringify(s.confirmation));
  add('confirmation_refuses_without_capability', [401, 403, 404].includes(s.confirmation[3].httpStatus), JSON.stringify(s.confirmation[3]));
  add('scan_ok', s.scan.httpStatus === 200 && s.scan.status === 'completed' && s.scan.itemType, JSON.stringify([s.scan.httpStatus, s.scan.status, s.scan.itemType]));
  add('elise_turns_ok', turns.every((k) => s[k]?.httpStatus === 200 && s[k]?.status === 'success'), turns.map((k) => `${s[k]?.httpStatus}/${s[k]?.status}`).join(' '));
  const ctl = s.elise_scan_handoff_complete_the_look?.completeTheLook;
  add('ctl_scanner_handoff_anchor_scanned_not_owned', ctl && ctl.anchorRelationship === 'scanned' && !ctl.anchorOwned, JSON.stringify(ctl));
  add('no_option_c_proposal_any_client', turns.every((k) => s[k] && !s[k].optionCProposal), turns.map((k) => s[k]?.optionCProposal).join(','));
  add('no_completion_claim', turns.every((k) => s[k] && !s[k].completionClaim), turns.map((k) => s[k]?.completionClaim).join(','));
  add('no_watchlist_write', s.watchesBefore !== null && s.watchesAfter === s.watchesBefore, `${s.watchesBefore}->${s.watchesAfter}`);
  add('session_deleted', s.sessionDeleted, s.sessionDeleted);
  const report = { probe: 'option-c-prod-smoke-v1', environment: 'production', at: new Date().toISOString(), scenarios: s, verdict: { pass: checks.every((c) => c.pass), checks } };
  assertEvidencePrivacy(report);
  fs.writeFileSync(REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

if (require.main === module) {
  run().then((r) => process.stdout.write(`verdict=${r.verdict.pass ? 'PASS' : 'FAIL'}\n`)).catch((e) => {
    const out = { probe: 'option-c-prod-smoke-v1', error: { code: e.code ?? 'UNEXPECTED', message: String(e.message).slice(0, 160) } };
    try { assertEvidencePrivacy(out); fs.writeFileSync(REPORT_FILE, `${JSON.stringify(out, null, 2)}\n`); } catch { /* quiet */ }
    process.exitCode = 1;
  });
}

module.exports = { run };
