#!/usr/bin/env node
'use strict';

/**
 * Build 42 — Visual Intelligence 2.0 + Elise Complete the Look live probe
 * (Staging only).
 *
 * Exercises the DEPLOYED Staging scan-identify and stylechat-generate with the
 * request shapes the released client builds, in one of two phases read from
 * b42-vi2-ctl-probe-plan.json:
 *   baseline  — new bundles deployed, every Build 42 flag still OFF
 *   activated — after the Build 42 flags were turned on, one at a time
 *
 * BUDGET (hard, per run): <= 6 image-mode scan requests, <= 2 commerce-only
 * requests, <= 9 Elise turns; aborts before a call that would exceed it.
 * Upper bound at the repository price record: well under $1 per run. No
 * benchmark, no retries beyond the functions' own ceilings, no second model
 * pass (shadow eligibility only logs).
 *
 * SAFETY: refuses the Production ref/URL. Uses the governed synthetic ACTIVE
 * account and only the repository's approved qa_fixtures images (never
 * bottom_skirt.jpg). Creates one chat session and deletes it; seeds labelled
 * Closet fixture rows only when the account has K+, and soft-deletes every
 * seeded row in `finally`. Elise reply text is sealed to the operator public
 * key (this repository is public); evidence otherwise holds codes, counts,
 * roles, hostnames, durations and hashed ids.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { assertNotProductionUrl, signInSyntheticUser, maskLine } = require('../scripts/synthetic-auth');
const { assertStagingOnly, assertEvidencePrivacy } = require('./run-elise-dominant-garment-live-probe');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const FIXTURE_DIR = path.join(REPO_ROOT, 'assets', 'qa_fixtures');
const APPROVED_FIXTURES = new Set(['outerwear.jpg', 'top.jpg', 'footwear.jpg', 'non_fashion.jpg']);
const PLAN = JSON.parse(fs.readFileSync(path.join(__dirname, 'b42-vi2-ctl-probe-plan.json'), 'utf8'));
const REPORT_FILE = 'b42-vi2-ctl-live-probe-report.json';
const LIMITS = Object.freeze({ image: 6, commerce: 2, elise: 9 });
const CAPABILITY_HEADER = { 'X-KScan-Client-Capabilities': 'oc01-products-v1' };
const ELISE_SPACING_MS = 16_000; // burst limit is 4 per minute per actor

const SEAL_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEA0l0S9woKc2LmY9DsYnZW
NHPtLVPm8kpGROlkeW6V1Oi/8yAjBAmDg7F/3LhJVeJXEiMmmPAq1cx/5unoZBC/
O0jEZdHDrRfROX7OhJhgJ/raXcNPRG6XuPb6j/LSaFEtDciPdd9KgTHxGB3YBBdq
SczEtpj2omE9NgV7SHFa5E6dIA/mf0MtD6eemX5dbyZ40KKIvLvqx7VpIHZo7/0k
5XQbrFg5mu+23Q1ziU8eGrhDu7XyUmqQy2PFgJarN2ifZf3eNEuAu8RY46toUqth
+Y5RmqsqT/kwWVHtlwzwdvdyDdhED2Jkkdtkrd+LaAem/syg/oRaA0WOjdbSeu9F
cobaBQ5rSiWY66iNRZFGrLqyLznsMINJWfkgAxG1JIv/LBZleJhhbksdGrr8aB1f
gZDpL0ZsfJMElvbqJp+LRYnz/GRth039+OVthp469egOPBN9pFlwI62PqRxvkhxM
WB0GI9L6Th/fcjr9iQb8t0FNoW2SGZp25/9mJ394hh+xAgMBAAE=
-----END PUBLIC KEY-----`;

/** Fixture Closet. No heels, clutch or loafers: those must surface as missing pieces. */
const SEED_CLOSET = [
  { key: 'leather_jacket', title: 'B42 probe black leather jacket', clothing_type: 'jacket', category: 'Outerwear', primary_color: 'black' },
  { key: 'denim_jacket', title: 'B42 probe blue denim jacket', clothing_type: 'jacket', category: 'Outerwear', primary_color: 'blue' },
  { key: 'jeans', title: 'B42 probe blue jeans', clothing_type: 'jeans', category: 'Bottoms', primary_color: 'blue' },
  { key: 'trousers', title: 'B42 probe black trousers', clothing_type: 'trousers', category: 'Bottoms', primary_color: 'black' },
  { key: 'tee', title: 'B42 probe white tee', clothing_type: 'tshirt', category: 'Tops', primary_color: 'white' },
  { key: 'blouse', title: 'B42 probe ivory silk blouse', clothing_type: 'blouse', category: 'Tops', primary_color: 'ivory' },
  { key: 'sneakers', title: 'B42 probe white sneakers', clothing_type: 'sneakers', category: 'Shoes', primary_color: 'white' },
  { key: 'retired_boots', title: 'B42 probe brown boots', clothing_type: 'boots', category: 'Shoes', primary_color: 'brown', deleteBeforeUse: true },
];

/** The released Scanner -> Elise handoff (app.js onAskStyleChat -> toServerSafeActiveContext). */
const RELEASED_CAMERA_HANDOFF = Object.freeze({
  source: 'camera',
  category: 'Leather Jacket',
  color: 'black',
  silhouette: 'cropped',
  material: 'leather',
  descriptors: ['moto', 'edgy'],
  analysisText: 'A cropped black leather moto jacket with silver zips and a notched collar.',
});

const GARMENT_WORDS = ['jacket', 'jackets', 'jeans', 'trousers', 'pants', 'tee', 't-shirt', 'tshirt', 'shirt', 'blouse', 'top', 'sneakers', 'trainers', 'boots', 'heels', 'pumps', 'loafers', 'flats', 'sandals', 'clutch', 'bag', 'skirt', 'dress', 'coat', 'blazer', 'sweater', 'knit', 'cardigan', 'belt', 'scarf', 'hat', 'denim', 'chinos', 'shoes', 'mules', 'shorts'];

class ProbeError extends Error {
  constructor(message, code) { super(message); this.name = 'ProbeError'; this.code = code; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHORT = (v, n = 120) => (typeof v === 'string' ? v.slice(0, n) : typeof v === 'number' || typeof v === 'boolean' ? v : null);
const hostOf = (u) => { try { return new URL(String(u)).hostname; } catch { return null; } };
const hashId = (v) => (v == null ? null : crypto.createHash('sha256').update(String(v)).digest('hex').slice(0, 12));
const percentile = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] : null; };

function seal(text) {
  const key = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(String(text ?? ''), 'utf8'), cipher.final()]);
  const wrappedKey = crypto.publicEncrypt({ key: SEAL_PUBLIC_KEY, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, key);
  return { alg: 'RSA-OAEP-256+A256GCM', wrappedKey: wrappedKey.toString('hex'), iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex'), ciphertext: ciphertext.toString('hex') };
}

function fixture(name) {
  if (!APPROVED_FIXTURES.has(name)) throw new ProbeError(`fixture not approved: ${name}`, 'FIXTURE');
  return fs.readFileSync(path.join(FIXTURE_DIR, name)).toString('base64');
}

function decodeSub(jwt) {
  try { return JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8')).sub; } catch { return null; }
}

/** "your black heels" -> garment head words claimed as the customer's. */
function possessiveGarments(text) {
  const out = [];
  const re = /\byour((?:\s+[a-z-]+){1,4})/gi;
  let m;
  while ((m = re.exec(String(text ?? ''))) !== null) {
    const words = m[1].trim().toLowerCase().split(/\s+/);
    const at = words.findIndex((w) => GARMENT_WORDS.includes(w));
    if (at >= 0) out.push(words.slice(0, at + 1).join(' '));
  }
  return out;
}

function makeBudget() {
  const used = { image: 0, commerce: 0, elise: 0 };
  return {
    used,
    take(kind) {
      if (used[kind] + 1 > LIMITS[kind]) throw new ProbeError(`budget exhausted for ${kind}`, 'BUDGET');
      used[kind] += 1;
    },
  };
}

async function post(url, headers, body, raw = false) {
  const startedAt = Date.now();
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: raw ? body : JSON.stringify(body) });
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { httpStatus: res.status, body: json, elapsedMs: Date.now() - startedAt };
}

function offersOf(body) {
  if (!body || typeof body !== 'object') return [];
  if (Array.isArray(body.purchaseOptions) && body.purchaseOptions.length) return body.purchaseOptions;
  if (Array.isArray(body.recommendedProducts)) return body.recommendedProducts;
  return [];
}

function summarizeOffer(o, rank) {
  const url = o?.productUrl ?? o?.url ?? o?.link ?? o?.purchaseUrl ?? null;
  const mc = o?.matchConfidence && typeof o.matchConfidence === 'object' ? o.matchConfidence : null;
  return {
    rank,
    title: SHORT(o?.title ?? o?.name, 80),
    merchant: SHORT(o?.merchant ?? o?.retailer ?? o?.source ?? o?.store, 40),
    host: hostOf(url),
    https: typeof url === 'string' && url.startsWith('https://'),
    hasPrice: o?.price != null || o?.priceText != null || o?.listedPrice != null,
    blackOwnedSignal: Object.keys(o ?? {}).some((k) => /black|ownership/i.test(k)) || /black.?owned/i.test(JSON.stringify(o?.badges ?? o?.labels ?? '')),
    matchConfidence: mc ? { class: SHORT(mc.class, 20), destination: SHORT(mc.destination, 20), band: SHORT(mc.agreementBand, 20), reasons: Array.isArray(mc.reasons) ? mc.reasons.slice(0, 10).map((r) => SHORT(r, 40)) : [] } : null,
    matchMetadataKeys: o?.matchMetadata && typeof o.matchMetadata === 'object' ? Object.keys(o.matchMetadata).slice(0, 12) : null,
  };
}

function summarizeScan(r) {
  const b = r.body && typeof r.body === 'object' ? r.body : {};
  const ident = b.identification && typeof b.identification === 'object' ? b.identification : null;
  const offers = offersOf(b);
  return {
    httpStatus: r.httpStatus,
    elapsedMs: r.elapsedMs,
    status: SHORT(b.status, 30),
    errorCode: SHORT(b.errorCode ?? b.code, 60),
    topLevelKeys: Object.keys(b).sort().slice(0, 60),
    commerceDeferred: b.commerceDeferred === true || b.commerce?.deferred === true,
    detected: Array.isArray(b.detectedGarments) ? b.detectedGarments.slice(0, 6).map((g) => ({ category: SHORT(g?.category, 40), subtype: SHORT(g?.subtype, 40), hasBounds: Boolean(g?.bounds) })) : null,
    identification: ident ? {
      item_type: SHORT(ident.item_type, 60), subtype: SHORT(ident.subtype, 60), primary_color: SHORT(ident.primary_color, 30),
      material_estimate: SHORT(ident.material_estimate, 40), silhouette: SHORT(ident.silhouette, 40), pattern: SHORT(ident.pattern, 30),
      brand_guess: SHORT(ident.brand_guess, 40), visible_brand_text: SHORT(ident.visible_brand_text, 40), logo_detected: ident.logo_detected ?? null,
      confidence_score: typeof ident.confidence_score === 'number' ? ident.confidence_score : null, non_fashion: ident.non_fashion === true,
    } : null,
    offerCount: offers.length,
    offers: offers.slice(0, 8).map((o, i) => summarizeOffer(o, i + 1)),
    similarityCount: Array.isArray(b.similarityMatches) ? b.similarityMatches.length : 0,
  };
}

function summarizeElise(r, ownIds, ownTypeById, replyText) {
  const b = r.body && typeof r.body === 'object' ? r.body : {};
  const meta = b.adviceMetadata && typeof b.adviceMetadata === 'object' ? b.adviceMetadata : null;
  const ctl = meta?.completeTheLook && typeof meta.completeTheLook === 'object' ? meta.completeTheLook : null;
  const refOk = (id) => ownIds.has(String(id).replace(/^closet:/, ''));
  const typeOf = (id) => ownTypeById.get(String(id).replace(/^closet:/, '')) ?? null;
  const looks = Array.isArray(meta?.looks) ? meta.looks : [];
  const possessives = possessiveGarments(replyText);
  const ownVocabulary = new Set([...ownTypeById.values()].flatMap((t) => String(t).toLowerCase().split(/[^a-z]+/)).filter(Boolean));
  const ownTitlesVocabulary = r._ownTitleWords ?? new Set();
  const SYNONYMS = { 't-shirt': 'tshirt', tee: 'tshirt', tshirt: 'tshirt', trainers: 'sneakers', pants: 'trousers', denim: 'jeans' };
  const canon = (w) => SYNONYMS[w] ?? w;
  const owned = new Set([...ownVocabulary, ...ownTitlesVocabulary].map(canon));
  const unsupported = possessives.filter((p) => !owned.has(canon(p.split(/\s+/).pop())));
  const c = b.commerceResults && typeof b.commerceResults === 'object' ? b.commerceResults : null;
  return {
    httpStatus: r.httpStatus,
    elapsedMs: r.elapsedMs,
    status: SHORT(b.status, 30),
    errorCode: SHORT(b.errorCode, 60),
    replyLength: typeof replyText === 'string' ? replyText.length : 0,
    replySealed: seal(replyText ?? ''),
    topLevelKeys: Object.keys(b).sort().slice(0, 40),
    adviceContractVersion: SHORT(b.adviceContractVersion, 40),
    intent: SHORT(meta?.intent, 40),
    looks: looks.slice(0, 4).map((l) => {
      const ids = Array.isArray(l?.candidateIds) ? l.candidateIds : [];
      const types = ids.map(typeOf);
      return { label: SHORT(l?.label, 30), count: ids.length, allOwnRefs: ids.every(refOk), types: types.map((t) => SHORT(t, 20)), outerCount: types.filter((t) => t === 'jacket').length };
    }),
    completeTheLook: ctl ? {
      contractVersion: SHORT(ctl.contractVersion, 40),
      mode: SHORT(ctl.mode, 20),
      anchor: { actorRelationship: SHORT(ctl.anchor?.actorRelationship, 20), role: SHORT(ctl.anchor?.role, 20), owned: ctl.anchor?.owned === true },
      looks: (Array.isArray(ctl.looks) ? ctl.looks : []).slice(0, 3).map((l) => ({
        occasion: SHORT(l?.occasion, 20),
        ownedRoles: (Array.isArray(l?.ownedItems) ? l.ownedItems : []).map((i) => SHORT(i?.role, 20)),
        ownedRefsAllOwn: (Array.isArray(l?.ownedItems) ? l.ownedItems : []).every((i) => refOk(i?.candidateId)),
        ownedTypes: (Array.isArray(l?.ownedItems) ? l.ownedItems : []).map((i) => SHORT(typeOf(i?.candidateId), 20)),
        missingRoles: (Array.isArray(l?.missingRoles) ? l.missingRoles : []).map((x) => SHORT(x, 20)),
        missingEvidenceIsExhaustive: l?.missingEvidenceIsExhaustive === true,
      })),
    } : null,
    possessiveGarments: possessives.slice(0, 12),
    unsupportedPossessives: unsupported.slice(0, 12),
    commerce: c ? {
      version: SHORT(c.version, 30), kind: SHORT(c.kind, 20), status: SHORT(c.status, 30), reasonCode: SHORT(c.reasonCode, 60),
      products: (Array.isArray(c.products) ? c.products : []).slice(0, 6).map((p) => ({
        title: SHORT(p?.title, 80), merchant: SHORT(p?.merchant, 40), host: hostOf(p?.productUrl),
        https: typeof p?.productUrl === 'string' && p.productUrl.startsWith('https://'), listedPrice: SHORT(p?.listedPrice, 24), source: SHORT(p?.source, 20),
      })),
    } : null,
  };
}

async function managementQuery(projectRef, token, query) {
  const res = await fetch(`https://api.supabase.com/v1/projects/${projectRef}/database/query`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query }),
  });
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

const LOG_MARKERS = ['[stylechat-generate] timeout', 'gemini_attempt_failed', 'gemini_error', 'second_pass_shadow_v1', 'match_confidence_v1', 'vri03_gemini_usage', '[shopping] provider=', 'elise_advice_outcome', 'elise_context_normalization_outcome', '[stylechat-generate] ok ', 'identity_ranking', 'oc01 '];

async function queryLogs(projectRef, token, startIso) {
  const where = LOG_MARKERS.map((m) => `event_message like '%${m.replace(/'/g, "''")}%'`).join(' or ');
  const sql = `select timestamp, event_message from logs where source = 'function_logs' and timestamp >= parseDateTimeBestEffort('${startIso}') and (${where}) order by timestamp asc limit 500`;
  const url = new URL(`https://api.supabase.com/v1/projects/${projectRef}/analytics/endpoints/logs`);
  url.searchParams.set('sql', sql);
  url.searchParams.set('iso_timestamp_start', startIso);
  url.searchParams.set('iso_timestamp_end', new Date(Date.now() + 60_000).toISOString());
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) return { ok: false, httpStatus: res.status, rows: [] };
  const body = await res.json().catch(() => ({}));
  return { ok: true, httpStatus: res.status, rows: Array.isArray(body?.result) ? body.result : [] };
}

const kv = (msg) => Object.fromEntries([...String(msg).matchAll(/([a-z0-9_]+)=([^\s]+)/gi)].map((m) => [m[1], m[2]]));
const jsonAfter = (msg, marker) => {
  const i = msg.indexOf(marker);
  if (i < 0) return null;
  const j = msg.indexOf('{', i);
  if (j < 0) return null;
  try { return JSON.parse(msg.slice(j)); } catch { return null; }
};
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o && o[k] !== undefined).map((k) => [k, Array.isArray(o[k]) ? o[k].slice(0, 12) : o[k]]));

function telemetryFrom(rows) {
  const t = { secondPassShadow: [], matchConfidence: [], scanGeminiUsage: [], shopping: [], adviceOutcome: [], contextNormalization: [], eliseOk: [], identityRanking: 0, oc01: 0 };
  for (const row of rows) {
    const m = String(row.event_message ?? '');
    if (m.includes('second_pass_shadow_v1')) t.secondPassShadow.push(pick(kv(m), ['request_mode', 'eligible', 'triggers', 'blocked', 'identity_evidence', 'max_additional_passes']));
    else if (m.includes('match_confidence_v1')) t.matchConfidence.push(pick(kv(m), ['request_mode', 'offers', 'verified_exact', 'probable', 'similar', 'unsupported', 'direct', 'search_handoff', 'invalid']));
    else if (m.includes('vri03_gemini_usage')) t.scanGeminiUsage.push(pick(kv(m), ['attempts', 'prompt_tokens', 'output_tokens', 'thoughts_tokens', 'request_mode', 'model']));
    else if (m.includes('[shopping] provider=')) t.shopping.push(pick(kv(m), ['provider', 'status', 'latencyMs', 'error', 'count']));
    else if (m.includes('elise_advice_outcome')) {
      const j = jsonAfter(m, 'elise_advice_outcome');
      if (j) t.adviceOutcome.push(pick(j, ['intent', 'completeTheLookMode', 'completeTheLookOwnedRefCount', 'completeTheLookMissingRoleCount', 'lookCount', 'candidateCount', 'focusResolution', 'gapCodes']));
    } else if (m.includes('elise_context_normalization_outcome')) {
      const j = jsonAfter(m, 'elise_context_normalization_outcome');
      if (j) t.contextNormalization.push(pick(j, ['receivedCount', 'acceptedCount', 'rejectedCount', 'normalizedContextCount', 'sourceTypeCounts', 'warningCodes', 'resolverOutcomeCounts', 'normalizationLatencyMs']));
    } else if (m.includes('[stylechat-generate] ok ')) t.eliseOk.push(pick(kv(m), ['elapsedMs', 'retried', 'fallback', 'tokens']));
    else if (m.includes('identity_ranking')) t.identityRanking += 1;
    else if (m.includes('[stylechat-generate] timeout') || m.includes('gemini_attempt_failed') || m.includes('gemini_error')) t.providerTimeoutsOrErrors = (t.providerTimeoutsOrErrors ?? 0) + 1;
    else if (m.includes('oc01 ')) t.oc01 += 1;
  }
  return t;
}

async function run(env = process.env) {
  for (const k of ['SUPABASE_STAGING_PROJECT_REF', 'SUPABASE_STAGING_URL', 'SUPABASE_STAGING_PUBLISHABLE_KEY', 'SUPABASE_ACCESS_TOKEN', 'STAGING_SYNTHETIC_ACTIVE_EMAIL', 'STAGING_SYNTHETIC_ACTIVE_PASSWORD']) {
    if (!env[k]) throw new ProbeError(`missing ${k}`, 'MISSING_ENV');
  }
  if (!['baseline', 'activated'].includes(PLAN.phase)) throw new ProbeError('unknown phase', 'PLAN');
  assertStagingOnly(env.SUPABASE_STAGING_PROJECT_REF, env.SUPABASE_STAGING_URL);
  assertNotProductionUrl(env.SUPABASE_STAGING_URL);
  process.stderr.write(`${maskLine(env.SUPABASE_ACCESS_TOKEN)}\n`);
  const phase = PLAN.phase;
  const base = env.SUPABASE_STAGING_URL.replace(/\/+$/, '');
  const key = env.SUPABASE_STAGING_PUBLISHABLE_KEY;
  const ref = env.SUPABASE_STAGING_PROJECT_REF;
  const scanUrl = `${base}/functions/v1/scan-identify`;
  const eliseUrl = `${base}/functions/v1/stylechat-generate`;
  const startIso = new Date(Date.now() - 5_000).toISOString();
  const budget = makeBudget();
  const s = {};
  const notes = [];

  // ── Unauthenticated / malformed (no spend) ────────────────────────────────
  const anonHeaders = { apikey: key };
  s.scan_unauthenticated = { httpStatus: (await post(scanUrl, anonHeaders, { mode: 'image', imageBase64: 'AAAA' })).httpStatus };
  s.scan_bad_token = { httpStatus: (await post(scanUrl, { ...anonHeaders, Authorization: 'Bearer not-a-jwt' }, { mode: 'image', imageBase64: 'AAAA' })).httpStatus };
  s.elise_unauthenticated = { httpStatus: (await post(eliseUrl, anonHeaders, { sessionId: crypto.randomUUID(), message: 'hi' })).httpStatus };

  const signIn = await signInSyntheticUser(base, key, env.STAGING_SYNTHETIC_ACTIVE_EMAIL, env.STAGING_SYNTHETIC_ACTIVE_PASSWORD);
  if (!signIn.ok) throw new ProbeError('synthetic sign-in failed', 'SIGN_IN');
  const token = signIn.accessToken;
  process.stderr.write(`${maskLine(token)}\n`);
  const userId = decodeSub(token);
  const auth = { apikey: key, Authorization: `Bearer ${token}` };
  const rest = `${base}/rest/v1`;
  const restHeaders = { ...auth, 'Content-Type': 'application/json' };

  s.scan_malformed_json = { httpStatus: (await post(scanUrl, auth, '{not json', true)).httpStatus };
  const commerceWithImage = await post(scanUrl, auth, { requestMode: 'commerce_only', identification: { item_type: 'jacket' }, imageBase64: 'AAAA' });
  s.scan_commerce_only_with_image = { httpStatus: commerceWithImage.httpStatus };
  const invalidImage = await post(scanUrl, auth, { mode: 'image', source: 'camera', imageBase64: Buffer.from('not-an-image-payload').toString('base64') });
  s.scan_invalid_image = { httpStatus: invalidImage.httpStatus, status: SHORT(invalidImage.body?.status, 30) };

  const permission = await fetch(`${rest}/ai_processing_permissions?select=granted,policy_version&user_id=eq.${userId}`, { headers: restHeaders }).then((r) => r.json()).catch(() => null);
  const consent = { granted: Array.isArray(permission) && permission[0]?.granted === true };
  if (!consent.granted) throw new ProbeError('synthetic account lacks current AI consent', 'NOT_GRANTED');
  const readKPlus = async () => (await fetch(`${rest}/rpc/has_active_k_plus`, { method: 'POST', headers: restHeaders, body: '{}' }).then((r) => r.json()).catch(() => null)) === true;
  let hasKPlus = await readKPlus();
  const kplusBefore = hasKPlus;
  // Temporary Staging K+ fixture (precedent: scripts/vto-e2e/lib/actors.mjs
  // seedVtoEntitlement). Only when the synthetic account has NO k_plus row at
  // all; the exact row is deleted in `finally`. Entitlement policy is untouched.
  let kplusFixture = false;
  const ensureKPlusFixture = async () => {
  if (!hasKPlus && PLAN.kplusFixture === true) {
    if (!/^[0-9a-f-]{36}$/i.test(String(userId))) throw new ProbeError('unexpected user id shape', 'USER_ID');
    const existing = await managementQuery(ref, env.SUPABASE_ACCESS_TOKEN, `select count(*)::int as n from public.user_entitlements where user_id = '${userId}' and entitlement_key = 'k_plus'`);
    if (Array.isArray(existing) && existing[0]?.n === 0) {
      await managementQuery(ref, env.SUPABASE_ACCESS_TOKEN,
        `insert into public.user_entitlements (user_id, entitlement_key, status, grant_reason, granted_at, expires_at, revoked_at, external_sync_status) `
        + `values ('${userId}', 'k_plus', 'active', 'complimentary_early_access', now(), now() + interval '30 minutes', null, 'not_required')`);
      kplusFixture = true;
      hasKPlus = await readKPlus();
    } else notes.push('K+ fixture skipped: a k_plus row already exists for the synthetic account');
  }
  };
  const removeKPlusFixture = async () => {
    if (!kplusFixture) return;
    await managementQuery(ref, env.SUPABASE_ACCESS_TOKEN, `delete from public.user_entitlements where user_id = '${userId}' and entitlement_key = 'k_plus' and grant_reason = 'complimentary_early_access' and granted_at >= '${startIso}'::timestamptz`);
    kplusFixture = false;
  };

  // ── Scanner (paid, bounded) ───────────────────────────────────────────────
  const scan = async (kind, body) => { budget.take(kind); return post(scanUrl, auth, body); };
  const image = (name, extra = {}) => ({ mode: 'image', source: 'camera', imageBase64: fixture(name), localPrivacyFiltered: false, ...extra });
  const scanSessionId = crypto.randomUUID();
  const detectRaw = await scan('image', image('outerwear.jpg', { multiItemDetection: true, requestMode: 'multi_item_detection', scanSessionId }));
  s.scan_detect_outerwear = summarizeScan(detectRaw);
  const garments = Array.isArray(detectRaw.body?.detectedGarments) ? detectRaw.body.detectedGarments : [];
  const target = garments.find((g) => /outer|jacket|coat/i.test(`${g?.category} ${g?.subtype}`)) ?? garments[0] ?? null;
  let selectedRaw = null;
  if (target?.candidateId) {
    selectedRaw = await scan('image', image('outerwear.jpg', {
      multiItemDetection: true, requestMode: 'selected_item', scanSessionId,
      ...(typeof detectRaw.body?.imageDigestPrefix === 'string' ? { imageDigestPrefix: detectRaw.body.imageDigestPrefix } : {}),
      selectedCandidate: { candidateId: target.candidateId, category: target.category, ...(target.subtype ? { subtype: target.subtype } : {}), ...(target.bounds ? { bounds: target.bounds } : {}) },
    }));
    s.scan_selected_jacket = summarizeScan(selectedRaw);
  } else notes.push('detection returned no candidate; selected_item skipped');
  const selectedIdent = selectedRaw?.body?.identification;
  if (selectedIdent && typeof selectedIdent === 'object' && selectedIdent.item_type) {
    const commerceRaw = await scan('commerce', {
      requestMode: 'commerce_only', identification: selectedIdent,
      ...(selectedRaw.body.attributes && typeof selectedRaw.body.attributes === 'object' ? { attributes: selectedRaw.body.attributes } : {}),
      ...(target?.candidateId ? { candidateId: String(target.candidateId) } : {}),
    });
    s.scan_commerce_jacket = summarizeScan(commerceRaw);
  }
  const logoRaw = await scan('image', image('top.jpg'));
  s.scan_logo_top = summarizeScan(logoRaw);
  if (logoRaw.body?.identification && typeof logoRaw.body.identification === 'object' && logoRaw.body.identification.item_type) {
    s.scan_commerce_logo_top = summarizeScan(await scan('commerce', {
      requestMode: 'commerce_only', identification: logoRaw.body.identification,
      ...(logoRaw.body.attributes && typeof logoRaw.body.attributes === 'object' ? { attributes: logoRaw.body.attributes } : {}),
    }));
  }
  s.scan_footwear = summarizeScan(await scan('image', image('footwear.jpg')));
  s.scan_non_fashion = summarizeScan(await scan('image', image('non_fashion.jpg')));

  // ── Elise (paid, bounded) ─────────────────────────────────────────────────
  const sessionId = crypto.randomUUID();
  await fetch(`${rest}/style_chat_sessions`, { method: 'POST', headers: { ...restHeaders, Prefer: 'return=minimal' }, body: JSON.stringify({ id: sessionId, user_id: userId, title: 'K Scan Build 42 probe', mode: 'general' }) });
  const seeded = [];
  let lastEliseAt = 0;
  const ownIds = new Set();
  const ownTypeById = new Map();
  const ownTitleWords = new Set();
  const refreshCloset = async () => {
    ownIds.clear(); ownTypeById.clear(); ownTitleWords.clear();
    const rows = hasKPlus ? await fetch(`${rest}/user_closet_items?select=id,clothing_type,category,title&deleted_at=is.null&limit=500`, { headers: restHeaders }).then((r) => r.json()).catch(() => []) : [];
    for (const row of Array.isArray(rows) ? rows : []) {
      ownIds.add(row.id);
      ownTypeById.set(row.id, row.clothing_type ?? row.category ?? null);
      for (const w of String(row.title ?? '').toLowerCase().split(/[^a-z-]+/)) if (w) ownTitleWords.add(w);
    }
    return Array.isArray(rows) ? rows.length : 0;
  };
  const elise = async (name, message, { activeContext, headers = {} } = {}) => {
    budget.take('elise');
    const wait = lastEliseAt + ELISE_SPACING_MS - Date.now();
    if (wait > 0) await sleep(wait);
    const saved = await fetch(`${rest}/style_chat_messages`, {
      method: 'POST', headers: { ...restHeaders, Prefer: 'return=representation' },
      body: JSON.stringify({ session_id: sessionId, user_id: userId, sender: 'user', content: message }),
    }).then((r) => r.json()).catch(() => null);
    const sourceMessageId = Array.isArray(saved) && typeof saved[0]?.id === 'string' ? saved[0].id : undefined;
    const r = await post(eliseUrl, { ...auth, ...headers }, { sessionId, message, requestId: `b42probe-${crypto.randomUUID()}`, ...(sourceMessageId ? { sourceMessageId } : {}), ...(activeContext ? { activeContext } : {}) });
    lastEliseAt = Date.now();
    r._ownTitleWords = ownTitleWords;
    const reply = typeof r.body?.message?.content === 'string' ? r.body.message.content : '';
    s[name] = summarizeElise(r, ownIds, ownTypeById, reply);
    return r;
  };

  let preSeedClosetCount = 0;
  let leftover = null;
  try {
    await ensureKPlusFixture();
    preSeedClosetCount = await refreshCloset();
    if (phase === 'activated' && hasKPlus && preSeedClosetCount === 0) {
      await elise('elise_scan_anchor_empty_closet', 'Complete the look', { activeContext: RELEASED_CAMERA_HANDOFF });
    } else if (phase === 'activated') notes.push(`empty-Closet scenario not runnable live: kplus=${hasKPlus} preSeedClosetCount=${preSeedClosetCount}`);

    if (hasKPlus) {
      for (const item of SEED_CLOSET) {
        const res = await fetch(`${rest}/user_closet_items`, {
          method: 'POST', headers: { ...restHeaders, Prefer: 'return=representation' },
          body: JSON.stringify({ user_id: userId, client_id: `b42probe-${crypto.randomUUID()}`, title: item.title, category: item.category, clothing_type: item.clothing_type, primary_color: item.primary_color, schema_version: 1, origin: 'direct_intake' }),
        });
        const row = await res.json().catch(() => null);
        if (Array.isArray(row) && row[0]?.id) seeded.push({ id: row[0].id, key: item.key, deleteBeforeUse: item.deleteBeforeUse === true });
        else notes.push(`seed failed for ${item.key}: http ${res.status}`);
      }
      for (const row of seeded.filter((x) => x.deleteBeforeUse)) {
        await fetch(`${rest}/user_closet_items?id=eq.${row.id}`, { method: 'PATCH', headers: { ...restHeaders, Prefer: 'return=minimal' }, body: JSON.stringify({ deleted_at: new Date().toISOString() }) });
      }
      await refreshCloset();
    } else notes.push('synthetic account has no active K+: Closet-backed scenarios run against an empty Closet');

    await elise('elise_text_anchor_owned', 'Build an outfit with my black leather jacket');
    await elise('elise_scan_anchor', 'Complete the look', { activeContext: RELEASED_CAMERA_HANDOFF });
    if (phase === 'activated') {
      const foreign = await managementQuery(ref, env.SUPABASE_ACCESS_TOKEN, `select id from public.user_closet_items where user_id <> '${userId}' and deleted_at is null limit 1`);
      const foreignId = Array.isArray(foreign) && foreign[0]?.id ? foreign[0].id : crypto.randomUUID();
      s.foreign_reference_source = Array.isArray(foreign) && foreign[0]?.id ? 'existing_foreign_row' : 'random_uuid';
      await elise('elise_foreign_closet_reference', 'Complete the look', { activeContext: { source: 'closet', visualContext: { sourceType: 'user_closet_item', itemId: foreignId, title: 'Closet item' } } });
      const retired = seeded.find((x) => x.deleteBeforeUse);
      if (retired) await elise('elise_deleted_closet_reference', 'Complete the look', { activeContext: { source: 'closet', visualContext: { sourceType: 'user_closet_item', itemId: retired.id, title: 'Closet item' } } });
      await elise('elise_missing_piece_shopping', 'Find me black heels to finish the evening look', { headers: CAPABILITY_HEADER });
    }
  } finally {
    for (const row of seeded.filter((x) => !x.deleteBeforeUse)) {
      await fetch(`${rest}/user_closet_items?id=eq.${row.id}`, { method: 'PATCH', headers: { ...restHeaders, Prefer: 'return=minimal' }, body: JSON.stringify({ deleted_at: new Date().toISOString() }) }).catch(() => {});
    }
    await fetch(`${rest}/style_chat_sessions?id=eq.${sessionId}`, { method: 'DELETE', headers: restHeaders }).catch(() => {});
    leftover = hasKPlus ? await fetch(`${rest}/user_closet_items?select=id&deleted_at=is.null&client_id=like.b42probe-*`, { headers: restHeaders }).then((r) => r.json()).catch(() => null) : [];
    await removeKPlusFixture().catch(() => {});
  }
  const kplusAfter = await readKPlus();

  await sleep(20_000);
  let logs = await queryLogs(ref, env.SUPABASE_ACCESS_TOKEN, startIso);
  for (let i = 0; i < 4 && logs.ok && telemetryFrom(logs.rows).scanGeminiUsage.length < budget.used.image - 1; i += 1) {
    await sleep(15_000);
    logs = await queryLogs(ref, env.SUPABASE_ACCESS_TOKEN, startIso);
  }
  const telemetry = telemetryFrom(logs.rows);

  // ── Checks ────────────────────────────────────────────────────────────────
  const checks = [];
  const add = (name, pass, detail) => checks.push({ name, pass: Boolean(pass), detail: String(detail).slice(0, 300) });
  const scans = ['scan_detect_outerwear', 'scan_selected_jacket', 'scan_logo_top', 'scan_footwear', 'scan_non_fashion'].filter((k) => s[k]);
  const allOffers = ['scan_selected_jacket', 'scan_commerce_jacket', 'scan_logo_top', 'scan_commerce_logo_top', 'scan_footwear'].flatMap((k) => s[k]?.offers ?? []);
  add('auth_scan_unauthenticated_rejected', s.scan_unauthenticated.httpStatus === 401, s.scan_unauthenticated.httpStatus);
  add('auth_scan_bad_token_rejected', s.scan_bad_token.httpStatus === 401, s.scan_bad_token.httpStatus);
  add('auth_elise_unauthenticated_rejected', s.elise_unauthenticated.httpStatus === 401, s.elise_unauthenticated.httpStatus);
  add('malformed_scan_not_5xx', s.scan_malformed_json.httpStatus >= 400 && s.scan_malformed_json.httpStatus < 500, s.scan_malformed_json.httpStatus);
  add('commerce_only_rejects_image_payload', s.scan_commerce_only_with_image.httpStatus === 400, s.scan_commerce_only_with_image.httpStatus);
  add('invalid_image_fails_safely', s.scan_invalid_image.httpStatus === 200 && s.scan_invalid_image.status === 'failed', JSON.stringify(s.scan_invalid_image));
  add('scan_requests_succeeded', scans.every((k) => s[k].httpStatus === 200), scans.map((k) => `${k}:${s[k].httpStatus}/${s[k].status}`).join(' '));
  add('non_fashion_rejected_without_offers', s.scan_non_fashion?.identification?.non_fashion === true || s.scan_non_fashion?.offerCount === 0, JSON.stringify({ nf: s.scan_non_fashion?.identification?.non_fashion, offers: s.scan_non_fashion?.offerCount }));
  add('merchant_destinations_https', allOffers.every((o) => o.https && o.host), `${allOffers.filter((o) => !(o.https && o.host)).length} of ${allOffers.length} offers lack an https host`);
  add('no_extra_scan_model_calls', telemetry.scanGeminiUsage.length <= budget.used.image && telemetry.scanGeminiUsage.every((u) => Number(u.attempts ?? 1) <= 2), `usageLines=${telemetry.scanGeminiUsage.length} imageRequests=${budget.used.image}`);
  const ctlScan = s.elise_scan_anchor?.completeTheLook;
  const ctlText = s.elise_text_anchor_owned?.completeTheLook;
  add('elise_turns_succeeded', Object.keys(s).filter((k) => k.startsWith('elise_') && k !== 'elise_unauthenticated').every((k) => s[k].httpStatus === 200 && s[k].status === 'success'), Object.keys(s).filter((k) => k.startsWith('elise_') && k !== 'elise_unauthenticated').map((k) => `${k}:${s[k].httpStatus}/${s[k].status}`).join(' '));
  if (phase === 'baseline') {
    add('baseline_no_match_confidence_field', allOffers.every((o) => o.matchConfidence === null), `${allOffers.filter((o) => o.matchConfidence).length} offers carry matchConfidence`);
    add('baseline_no_shadow_log', telemetry.secondPassShadow.length === 0, telemetry.secondPassShadow.length);
    add('baseline_no_complete_the_look_metadata', !ctlScan && !ctlText, JSON.stringify({ scan: Boolean(ctlScan), text: Boolean(ctlText) }));
  } else {
    add('match_confidence_on_every_offer', allOffers.length > 0 && allOffers.every((o) => ['verified_exact', 'probable', 'similar', 'unsupported'].includes(o.matchConfidence?.class)), `${allOffers.length} offers`);
    add('verified_exact_only_with_identity_reason', allOffers.filter((o) => o.matchConfidence?.class === 'verified_exact').every((o) => o.matchConfidence.reasons.includes('verified_product_identity')), JSON.stringify(allOffers.filter((o) => o.matchConfidence?.class === 'verified_exact').map((o) => o.matchConfidence.reasons)));
    add('shadow_eligibility_logged_only', telemetry.secondPassShadow.length >= 1 && telemetry.secondPassShadow.every((x) => x.max_additional_passes === '1'), JSON.stringify(telemetry.secondPassShadow));
    add('ctl_scan_anchor_present_and_not_owned', ctlScan && ctlScan.anchor.owned === false && ctlScan.anchor.actorRelationship === 'scanned', JSON.stringify(ctlScan?.anchor ?? null));
    add('ctl_scan_no_second_outer_layer', ctlScan && ctlScan.looks.every((l) => !l.ownedRoles.includes('outer') && !l.ownedTypes.includes('jacket')), JSON.stringify(ctlScan?.looks?.map((l) => l.ownedTypes) ?? null));
    add('ctl_owned_refs_are_actor_rows', [ctlScan, ctlText].filter(Boolean).every((c) => c.looks.every((l) => l.ownedRefsAllOwn)), 'owned refs checked against the actor\'s live Closet');
    add('ctl_text_anchor_no_doubled_role', !ctlText || ctlText.looks.every((l) => !l.ownedRoles.includes(ctlText.anchor.role)), JSON.stringify(ctlText?.looks?.map((l) => l.ownedRoles) ?? null));
    add('ctl_prose_no_unsupported_possessives', ['elise_scan_anchor', 'elise_text_anchor_owned'].every((k) => (s[k]?.unsupportedPossessives ?? []).length === 0), JSON.stringify(['elise_scan_anchor', 'elise_text_anchor_owned'].map((k) => s[k]?.unsupportedPossessives)));
    add('foreign_reference_never_owned', !s.elise_foreign_closet_reference?.completeTheLook?.anchor?.owned, JSON.stringify(s.elise_foreign_closet_reference?.completeTheLook?.anchor ?? null));
    add('deleted_reference_never_owned', !s.elise_deleted_closet_reference?.completeTheLook?.anchor?.owned, JSON.stringify(s.elise_deleted_closet_reference?.completeTheLook?.anchor ?? null));
    const shop = s.elise_missing_piece_shopping?.commerce;
    add('missing_piece_commerce_read_only_real_links', !shop || shop.products.every((p) => p.https && p.host), JSON.stringify(shop ? { status: shop.status, n: shop.products.length } : null));
  }
  add('fixtures_cleaned_up', Array.isArray(leftover) && leftover.length === 0, JSON.stringify(Array.isArray(leftover) ? leftover.length : 'unreadable'));
  add('kplus_state_restored', kplusAfter === kplusBefore, JSON.stringify({ kplusBefore, kplusAfter }));

  const scanLatency = scans.filter((k) => k !== 'scan_non_fashion').map((k) => s[k].elapsedMs);
  const report = {
    probe: 'b42-vi2-ctl-live-probe-v1',
    environment: 'staging',
    phase,
    startedAt: startIso,
    finishedAt: new Date().toISOString(),
    account: { consentGranted: consent.granted, kplusBefore, kplusDuringElise: hasKPlus, kplusAfter, preSeedClosetCount, seeded: seeded.length },
    budget: { limits: LIMITS, used: budget.used },
    latency: { scanImageMs: scanLatency, scanImageP50: percentile(scanLatency, 0.5), scanImageMax: Math.max(...scanLatency), commerceOnlyMs: s.scan_commerce_jacket?.elapsedMs ?? null },
    scenarios: s,
    telemetry: { logQueryOk: logs.ok, ...telemetry },
    notes,
    verdict: { pass: checks.every((c) => c.pass), checks },
  };
  assertEvidencePrivacy(report);
  fs.writeFileSync(REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

/** Zero-spend: tally provider-error codes in a window. Codes and counts only. */
const DIAG_MARKERS = ['[stylechat-generate] timeout', '[stylechat-generate] error elapsedMs', 'gemini_attempt_failed', 'gemini_http_error', 'gemini_error', 'gemini_parse_failure', 'gemini_empty', 'gemini_response', 'fallback_after_retry', 'empty_final_text_fallback', 'returned_best_effort', 'gemini_usage', 'commerce_only provider error', 'image commerce provider error', 'second_pass_shadow_v1', 'match_confidence_v1', 'elise_advice_outcome'];
const DIAG_KEYS = ['mode', 'surface', 'attempt', 'model', 'httpStatus', 'kind', 'code', 'status', 'errorCode', 'errorStatus', 'attempts', 'retrying', 'finishReason', 'blockReason', 'request_mode'];
async function diagnose(env = process.env) {
  assertStagingOnly(env.SUPABASE_STAGING_PROJECT_REF, env.SUPABASE_STAGING_URL);
  process.stderr.write(`${maskLine(env.SUPABASE_ACCESS_TOKEN)}\n`);
  const { start, end } = PLAN.window ?? {};
  if (!start || !end) throw new ProbeError('diagnose needs plan.window', 'PLAN');
  const where = DIAG_MARKERS.map((m) => `event_message like '%${m}%'`).join(' or ');
  const sql = `select timestamp, event_message from logs where source = 'function_logs' and (${where}) order by timestamp asc limit 1000`;
  const url = new URL(`https://api.supabase.com/v1/projects/${env.SUPABASE_STAGING_PROJECT_REF}/analytics/endpoints/logs`);
  url.searchParams.set('sql', sql);
  url.searchParams.set('iso_timestamp_start', start);
  url.searchParams.set('iso_timestamp_end', end);
  const res = await fetch(url, { headers: { Authorization: `Bearer ${env.SUPABASE_ACCESS_TOKEN}` } });
  const body = res.ok ? await res.json().catch(() => ({})) : {};
  const rows = Array.isArray(body?.result) ? body.result : [];
  const tally = {};
  const timeline = [];
  for (const row of rows) {
    const m = String(row.event_message ?? '');
    const fn = m.includes('[scan-identify]') ? 'scan' : m.includes('[stylechat-generate]') ? 'elise' : 'other';
    const marker = DIAG_MARKERS.find((x) => m.includes(x)) ?? 'other';
    const fields = pick(kv(m), DIAG_KEYS);
    const keyStr = `${fn}:${marker}:${fields.httpStatus ?? ''}:${fields.kind ?? fields.errorStatus ?? fields.finishReason ?? ''}`;
    tally[keyStr] = (tally[keyStr] ?? 0) + 1;
    if (timeline.length < 80 && !/gemini_response|gemini_usage/.test(marker)) timeline.push({ t: String(row.timestamp).slice(0, 19), fn, marker, ...fields });
  }
  const report = { probe: 'b42-vi2-ctl-live-probe-v1', phase: 'diagnose', window: { start, end }, logQuery: { ok: res.ok, httpStatus: res.status, rows: rows.length }, tally, timeline };
  assertEvidencePrivacy(report);
  fs.writeFileSync(REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`);
  return { verdict: { pass: res.ok } };
}

module.exports = { run, diagnose, possessiveGarments, summarizeOffer };

if (require.main === module) {
  (PLAN.phase === 'diagnose' ? diagnose() : run()).then((r) => {
    process.stdout.write(`verdict=${r.verdict.pass ? 'PASS' : 'FAIL'}\n`);
  }).catch((error) => {
    const out = { probe: 'b42-vi2-ctl-live-probe-v1', error: { code: error.code ?? 'UNEXPECTED', message: String(error.message).slice(0, 200) } };
    try { assertEvidencePrivacy(out); fs.writeFileSync(REPORT_FILE, `${JSON.stringify(out, null, 2)}\n`); } catch { /* keep quiet */ }
    process.stderr.write(`probe failed: ${out.error.code}\n`);
    process.exitCode = 1;
  });
}
