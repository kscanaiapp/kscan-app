#!/usr/bin/env node
'use strict';

/**
 * Build 42 Production smoke (owner-authorized, 2026-12-02). Non-destructive.
 * Account: the Production review account (PRODUCTION_REVIEW_*). No K+ grant,
 * no Closet seeding, no purchase. One chat session is created and deleted.
 * BUDGET (hard): 1 image scan, 2 Elise turns. Elise reply text is sealed to the
 * operator public key; evidence is codes, counts, roles and booleans only.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { maskLine } = require('../scripts/synthetic-auth');
const { assertEvidencePrivacy } = require('./run-elise-dominant-garment-live-probe');
const { possessiveGarments } = require('./run-b42-vi2-ctl-live-probe');

const PRODUCTION_REF = 'wyyuqfdxucjksghsmhry';
const REPORT_FILE = 'b42-prod-smoke-report.json';
const FIXTURE = path.resolve(__dirname, '..', '..', 'assets', 'qa_fixtures', 'top.jpg');
const HANDOFF = { source: 'camera', category: 'Leather Jacket', color: 'black', silhouette: 'cropped', material: 'leather', descriptors: ['moto'], analysisText: 'A cropped black leather moto jacket.' };

const SHORT = (v, n = 60) => (typeof v === 'string' ? v.slice(0, n) : typeof v === 'number' || typeof v === 'boolean' ? v : null);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function post(url, headers, body) {
  const t = Date.now();
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { httpStatus: res.status, body: json, elapsedMs: Date.now() - t };
}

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
  const s = {};
  s.scan_unauthenticated = (await post(scanUrl, { apikey: key }, { mode: 'image', imageBase64: 'AAAA' })).httpStatus;
  s.elise_unauthenticated = (await post(eliseUrl, { apikey: key }, { sessionId: crypto.randomUUID(), message: 'hi' })).httpStatus;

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

  const scan = await post(scanUrl, auth, { mode: 'image', source: 'camera', imageBase64: fs.readFileSync(FIXTURE).toString('base64'), localPrivacyFiltered: false });
  const ident = scan.body?.identification ?? {};
  s.scan = { httpStatus: scan.httpStatus, elapsedMs: scan.elapsedMs, status: SHORT(scan.body?.status, 20), itemType: SHORT(ident.item_type, 40), keys: Object.keys(scan.body ?? {}).sort(), offersCarryMatchConfidence: (scan.body?.purchaseOptions ?? []).some((o) => o?.matchConfidence) };

  const sessionId = crypto.randomUUID();
  await fetch(`${rest}/style_chat_sessions`, { method: 'POST', headers: { ...restHeaders, Prefer: 'return=minimal' }, body: JSON.stringify({ id: sessionId, user_id: userId, title: 'K Scan smoke', mode: 'general' }) });
  try {
    const turn = async (name, message, activeContext) => {
      const saved = await fetch(`${rest}/style_chat_messages`, { method: 'POST', headers: { ...restHeaders, Prefer: 'return=representation' }, body: JSON.stringify({ session_id: sessionId, user_id: userId, sender: 'user', content: message }) }).then((r) => r.json()).catch(() => null);
      const sourceMessageId = Array.isArray(saved) && typeof saved[0]?.id === 'string' ? saved[0].id : undefined;
      const r = await post(eliseUrl, auth, { sessionId, message, requestId: `b42smoke-${crypto.randomUUID()}`, ...(sourceMessageId ? { sourceMessageId } : {}), ...(activeContext ? { activeContext } : {}) });
      const reply = typeof r.body?.message?.content === 'string' ? r.body.message.content : '';
      const ctl = r.body?.adviceMetadata?.completeTheLook;
      s[name] = {
        httpStatus: r.httpStatus, elapsedMs: r.elapsedMs, status: SHORT(r.body?.status, 20), replyLength: reply.length,
        keys: Object.keys(r.body ?? {}).sort(),
        completeTheLook: ctl ? { mode: SHORT(ctl.mode, 20), anchorRelationship: SHORT(ctl.anchor?.actorRelationship, 20), anchorRole: SHORT(ctl.anchor?.role, 20), anchorOwned: ctl.anchor?.owned === true, looks: (ctl.looks ?? []).map((l) => ({ occasion: SHORT(l?.occasion, 20), ownedRoles: (l?.ownedItems ?? []).map((i) => SHORT(i?.role, 12)) })) } : null,
        possessiveGarmentCount: possessiveGarments(reply).length,
      };
    };
    await turn('elise_scan_handoff_complete_the_look', 'Complete the look', HANDOFF);
    await sleep(16_000);
    await turn('elise_plain_turn', 'What colours go with white sneakers?');
  } finally {
    await fetch(`${rest}/style_chat_sessions?id=eq.${sessionId}`, { method: 'DELETE', headers: restHeaders }).catch(() => {});
  }

  const checks = [];
  const add = (n, p, d) => checks.push({ name: n, pass: Boolean(p), detail: String(d).slice(0, 200) });
  add('scan_unauthenticated_401', s.scan_unauthenticated === 401, s.scan_unauthenticated);
  add('elise_unauthenticated_401', s.elise_unauthenticated === 401, s.elise_unauthenticated);
  add('scan_ok', s.scan.httpStatus === 200 && s.scan.status === 'completed' && s.scan.itemType, JSON.stringify([s.scan.httpStatus, s.scan.status, s.scan.itemType]));
  add('scan_no_match_confidence_while_off', !s.scan.offersCarryMatchConfidence, s.scan.offersCarryMatchConfidence);
  add('elise_turns_ok', ['elise_scan_handoff_complete_the_look', 'elise_plain_turn'].every((k) => s[k]?.httpStatus === 200 && s[k]?.status === 'success'), ['elise_scan_handoff_complete_the_look', 'elise_plain_turn'].map((k) => `${s[k]?.httpStatus}/${s[k]?.status}`).join(' '));
  const ctl = s.elise_scan_handoff_complete_the_look?.completeTheLook;
  add('ctl_anchor_is_scanned_not_owned', ctl && ctl.anchorRelationship === 'scanned' && !ctl.anchorOwned, JSON.stringify(ctl));
  add('ctl_no_second_outer', !ctl || ctl.looks.every((l) => !l.ownedRoles.includes('outer')), JSON.stringify(ctl?.looks ?? null));
  const report = { probe: 'b42-prod-smoke-v1', environment: 'production', at: new Date().toISOString(), scenarios: s, verdict: { pass: checks.every((c) => c.pass), checks } };
  assertEvidencePrivacy(report);
  fs.writeFileSync(REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

if (require.main === module) {
  run().then((r) => process.stdout.write(`verdict=${r.verdict.pass ? 'PASS' : 'FAIL'}\n`)).catch((e) => {
    const out = { probe: 'b42-prod-smoke-v1', error: { code: e.code ?? 'UNEXPECTED', message: String(e.message).slice(0, 160) } };
    try { assertEvidencePrivacy(out); fs.writeFileSync(REPORT_FILE, `${JSON.stringify(out, null, 2)}\n`); } catch { /* quiet */ }
    process.exitCode = 1;
  });
}
