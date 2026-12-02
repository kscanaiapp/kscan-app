/**
 * Build 42 — Elise Complete the Look v1.
 *
 * Organised around the customer promises in the Build 42 brief (Workstream B):
 * owned-item claims are backed by real owned references, missing pieces are
 * never presented as owned, an empty Closet still gets clearly-labelled ideas,
 * the anchor's role is never doubled, and flag-off is byte-identical.
 */
import assert from 'node:assert/strict';

import {
  buildCompleteTheLook,
  buildCompleteTheLookPromptBlock,
  completeTheLookToAdviceLooks,
  COMPLETE_THE_LOOK_LIMITS,
  ELISE_COMPLETE_THE_LOOK_CONTRACT_VERSION,
  isCompleteTheLookRequest,
} from './eliseCompleteTheLook.ts';
import { buildMultiLooks } from './eliseWardrobeGap.ts';
import { rankAndBoundCandidates } from './eliseCompatibilityScoring.ts';
import { runEliseAdvicePipeline } from './eliseAdvicePipeline.ts';
import { buildClosetCensus, CENSUS_ROW_CAP } from './eliseClosetCensus.ts';
import { normalizeWardrobeCandidate } from './eliseFashionFeatures.ts';
import { readEliseBackendConfig } from './eliseConfig.ts';
import { escapePromptData } from './promptHardening.ts';
import { enforceOwnershipProseSafety } from './eliseOwnershipProseSafety.ts';
import type {
  EliseFocusedItem,
  EliseScoredCandidate,
  EliseWardrobeCandidate,
} from './eliseAdviceTypes.ts';
import type { EliseWardrobeDataSource } from './eliseWardrobeRetrieval.ts';
import type { EliseVisualContextEnvelope } from './eliseVisualContextTypes.ts';

const ACTOR = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

let seq = 0;
function uuid(): string {
  seq += 1;
  return `a0000000-0000-4000-8000-${String(seq).padStart(12, '0')}`;
}

function closetRow(input: {
  id: string;
  title: string;
  clothingType: string;
  subtype?: string;
  color?: string;
  userId?: string;
}): Record<string, unknown> {
  return {
    id: input.id,
    user_id: input.userId ?? ACTOR,
    title: input.title,
    category: input.clothingType,
    color: input.color ? [input.color] : [],
    brand: null,
    material: null,
    snapshot_payload: { metadata: { subcategory: input.subtype ?? null } },
  };
}

function candidate(input: {
  id?: string;
  title: string;
  category: string;
  subtype?: string;
  color?: string;
  relationship?: 'owned' | 'saved' | 'discovered' | 'shared';
}): EliseWardrobeCandidate {
  const id = input.id ?? uuid();
  const relationship = input.relationship ?? 'owned';
  return normalizeWardrobeCandidate({
    candidateId: `${relationship === 'owned' ? 'closet' : relationship}:${id}`,
    sourceType: relationship === 'owned' ? 'closet' : relationship === 'saved' ? 'saved_scan' : 'commerce_product',
    actorRelationship: relationship,
    row: closetRow({ id, title: input.title, clothingType: input.category, subtype: input.subtype, color: input.color }),
    canonicalResourceIds: { itemId: id },
  });
}

function scored(c: EliseWardrobeCandidate, total = 0.7): EliseScoredCandidate {
  return {
    candidate: c,
    score: {
      total,
      dimensions: {
        categoryRole: 0.5, colorHarmony: 0.5, silhouetteBalance: 0.5, materialTexture: 0.5,
        formality: 0.5, season: 0.5, occasion: 0.5, signatureStyle: 0.5, ownershipPriority: 1,
        redundancyPenalty: 0.7,
      },
      reasons: [],
      warnings: [],
    },
    recommendationRole: 'alternative',
  };
}

function scannedFocus(title: string, category: string): EliseFocusedItem {
  const anchor = normalizeWardrobeCandidate({
    candidateId: 'focused_scan:ev-0',
    sourceType: 'focused_scan',
    actorRelationship: 'scanned',
    row: { title, category, color: ['black'] },
    canonicalResourceIds: {},
  });
  return { evidenceId: 'ev-0', actorRelationship: 'scanned', candidate: anchor, resolution: 'current_scan' };
}

const JACKET_FOCUS = () => scannedFocus('Black leather jacket', 'jacket');

/** The Closet from the defect reproduction: two other jackets, two bottoms, a tee, two pairs of shoes. */
function defectCloset() {
  return {
    denimJacket: candidate({ title: 'Blue denim jacket', category: 'jacket', color: 'blue' }),
    bomber: candidate({ title: 'Olive bomber', category: 'bomber', color: 'olive' }),
    jeans: candidate({ title: 'Blue jeans', category: 'jeans', color: 'blue' }),
    chinos: candidate({ title: 'Beige chinos', category: 'chinos', color: 'beige' }),
    tee: candidate({ title: 'White tee', category: 'tshirt', color: 'white' }),
    sneakers: candidate({ title: 'White sneakers', category: 'sneakers', color: 'white' }),
    boots: candidate({ title: 'Black chelsea boots', category: 'boots', subtype: 'chelsea', color: 'black' }),
    // Outer layers WITH strong occasion signals: the most tempting doubles.
    tuxedoBlazer: candidate({ title: 'Black tuxedo blazer', category: 'blazer', subtype: 'tuxedo', color: 'black' }),
    tailoredBlazer: candidate({ title: 'Navy tailored blazer', category: 'blazer', subtype: 'tailored', color: 'navy' }),
  };
}

function roleOf(shortlist: EliseScoredCandidate[], id: string): string | null {
  return shortlist.find((s) => s.candidate.candidateId === id)?.candidate.layeringRole ?? null;
}

// ─────────────────────────── defect reproduction ─────────────────────────────

Deno.test('DEFECT B42-CTL-01 (pre-existing): buildMultiLooks puts a second outer layer around a scanned jacket', () => {
  const closet = defectCloset();
  const focus = JACKET_FOCUS();
  const shortlist = rankAndBoundCandidates({
    focus,
    candidates: Object.values(closet),
    intent: 'build_outfit',
    occasionTokens: [],
    seasonTokens: [],
    signatureStyleTokens: [],
  });
  const legacy = buildMultiLooks({ intent: 'build_outfit', shortlist, wardrobeGap: null, conciergeV1: true }) ?? [];
  const doubled = legacy.filter((look) => look.candidateIds.some((id) => roleOf(shortlist, id) === 'outer'));
  // Characterises the defect this module repairs. If this ever stops holding,
  // the legacy builder changed and the repair rationale must be re-checked.
  assert.ok(doubled.length >= 1, 'expected the legacy builder to double the outer layer');

  const ctl = buildCompleteTheLook({ focused: focus, shortlist })!;
  for (const look of ctl.looks) {
    assert.equal(
      look.ownedItems.some((item) => item.role === 'outer'),
      false,
      `${look.occasion} must not add a second outer layer around a jacket`,
    );
  }
});

// ─────────────────────────────── core contract ───────────────────────────────

Deno.test('CTL: three occasion looks around a scanned jacket, each covering top, bottom and shoe', () => {
  const closet = defectCloset();
  const shortlist = Object.values(closet).map((c) => scored(c));
  const result = buildCompleteTheLook({ focused: JACKET_FOCUS(), shortlist })!;

  assert.equal(result.contractVersion, ELISE_COMPLETE_THE_LOOK_CONTRACT_VERSION);
  assert.equal(result.mode, 'wardrobe');
  assert.deepEqual(result.looks.map((l) => l.occasion), ['casual', 'smart_casual', 'evening']);
  assert.deepEqual(result.looks.map((l) => l.lookId), ['look_1', 'look_2', 'look_3']);
  assert.equal(result.anchor.role, 'outer');
  assert.equal(result.anchor.owned, false);
  for (const look of result.looks) {
    const covered = new Set([...look.ownedItems.map((i) => i.role), ...look.missingRoles]);
    for (const role of ['base', 'bottom', 'shoe']) {
      assert.ok(covered.has(role as never), `${look.occasion} must fill or report ${role}`);
    }
    assert.ok(look.ownedItems.length <= COMPLETE_THE_LOOK_LIMITS.ownedItemsPerLook);
  }
});

Deno.test('CTL: evening never uses sneakers; it uses a dressier owned shoe', () => {
  const closet = defectCloset();
  const shortlist = Object.values(closet).map((c) => scored(c));
  const evening = buildCompleteTheLook({ focused: JACKET_FOCUS(), shortlist })!.looks.find((l) => l.occasion === 'evening')!;
  const ids = evening.ownedItems.map((i) => i.candidateId);
  assert.equal(ids.includes(closet.sneakers.candidateId), false);
  assert.equal(ids.includes(closet.boots.candidateId), true);
});

Deno.test('CTL: with only sneakers owned, evening reports the shoe as missing rather than mis-styling', () => {
  const tee = candidate({ title: 'White tee', category: 'tshirt' });
  const jeans = candidate({ title: 'Black jeans', category: 'jeans' });
  const sneakers = candidate({ title: 'White sneakers', category: 'sneakers' });
  const result = buildCompleteTheLook({ focused: JACKET_FOCUS(), shortlist: [tee, jeans, sneakers].map((c) => scored(c)) })!;
  const evening = result.looks.find((l) => l.occasion === 'evening')!;
  assert.ok(evening.missingRoles.includes('shoe'));
  assert.ok(evening.missingPieceCodes.includes('missing_shoe'));
  assert.ok(evening.missingCategoryHints.includes('shoes'));
  assert.equal(evening.ownedItems.some((i) => i.candidateId === sneakers.candidateId), false);
});

Deno.test('CTL: only OWNED shortlist candidates can become owned references', () => {
  const owned = candidate({ title: 'Blue jeans', category: 'jeans' });
  const saved = candidate({ title: 'Saved silk blouse', category: 'blouse', relationship: 'saved' });
  const discovered = candidate({ title: 'Shop loafers', category: 'loafers', relationship: 'discovered' });
  const shared = candidate({ title: 'Friend heels', category: 'heels', relationship: 'shared' });
  const result = buildCompleteTheLook({
    focused: JACKET_FOCUS(),
    shortlist: [saved, discovered, shared, owned].map((c) => scored(c, 0.95)),
  })!;
  const allowed = new Set([owned.candidateId]);
  for (const look of result.looks) {
    for (const item of look.ownedItems) assert.ok(allowed.has(item.candidateId), `${item.candidateId} is not owned`);
    // The saved blouse and discovered loafers do not fill base/shoe; they stay missing.
    assert.ok(look.missingRoles.includes('base'));
    assert.ok(look.missingRoles.includes('shoe'));
  }
});

Deno.test('CTL: empty Closet -> clearly generic looks with no ownership and nothing for released clients to render', () => {
  const result = buildCompleteTheLook({ focused: JACKET_FOCUS(), shortlist: [] })!;
  assert.equal(result.mode, 'generic');
  assert.equal(result.looks.length, 3);
  for (const look of result.looks) {
    assert.deepEqual(look.ownedItems, []);
    assert.deepEqual(look.missingRoles, ['base', 'bottom', 'shoe']);
    assert.equal(look.missingEvidenceIsExhaustive, false);
  }
  assert.deepEqual(completeTheLookToAdviceLooks(result), []);
  const prompt = buildCompleteTheLookPromptBlock(result, escapePromptData).join('\n');
  assert.ok(prompt.includes('mode=generic'));
  assert.ok(prompt.includes('general styling ideas'));
  assert.ok(prompt.includes('NOT owned by the customer'));
});

Deno.test('CTL: the anchor role is never filled again, for every anchor role', () => {
  const closet = [
    candidate({ title: 'White tee', category: 'tshirt' }),
    candidate({ title: 'Oxford shirt', category: 'shirt' }),
    candidate({ title: 'Grey sweater', category: 'sweater' }),
    candidate({ title: 'Blue jeans', category: 'jeans' }),
    candidate({ title: 'Black trousers', category: 'trousers' }),
    candidate({ title: 'Wrap dress', category: 'dress' }),
    candidate({ title: 'White sneakers', category: 'sneakers' }),
    candidate({ title: 'Black heels', category: 'heels' }),
    candidate({ title: 'Wool coat', category: 'coat' }),
    candidate({ title: 'Leather tote', category: 'tote' }),
  ].map((c) => scored(c));
  const anchors: Array<[string, string]> = [
    ['Scanned jeans', 'jeans'],
    ['Scanned blouse', 'blouse'],
    ['Scanned cardigan', 'cardigan'],
    ['Scanned dress', 'dress'],
    ['Scanned loafers', 'loafers'],
    ['Scanned bag', 'bag'],
    ['Scanned trench', 'trench'],
  ];
  for (const [title, category] of anchors) {
    const result = buildCompleteTheLook({ focused: scannedFocus(title, category), shortlist: closet })!;
    assert.ok(result, `${category} anchor should compose`);
    for (const look of result.looks) {
      const roles = look.ownedItems.map((i) => i.role);
      assert.equal(roles.includes(result.anchor.role), false, `${category}: ${result.anchor.role} doubled in ${look.occasion}`);
      assert.equal(new Set(roles).size, roles.length, `${category}: a role appears twice in ${look.occasion}`);
      if (result.anchor.role === 'one_piece' || roles.includes('one_piece')) {
        assert.equal(roles.includes('base') || roles.includes('bottom'), false, `${category}: one-piece worn with top/bottom`);
      }
    }
  }
});

Deno.test('CTL: a one-piece stands in for a missing top AND bottom, never displacing owned pieces', () => {
  const dress = candidate({ title: 'Black slip dress', category: 'dress', subtype: 'slip dress' });
  const heels = candidate({ title: 'Black heels', category: 'heels' });
  const result = buildCompleteTheLook({ focused: scannedFocus('Scanned loafers', 'loafers'), shortlist: [dress, heels].map((c) => scored(c)) })!;
  // One dress is one outfit: the other occasions resolve to the same owned set
  // and are de-duplicated rather than relabelled.
  assert.equal(result.looks.length, 1);
  assert.deepEqual(result.looks[0].ownedItems.map((i) => i.role), ['one_piece']);
  assert.deepEqual(result.looks[0].missingRoles, []);

  const tee = candidate({ title: 'White tee', category: 'tshirt' });
  const withTop = buildCompleteTheLook({ focused: scannedFocus('Scanned loafers', 'loafers'), shortlist: [dress, tee].map((c) => scored(c)) })!;
  for (const look of withTop.looks) {
    // Top is owned, bottom is not: the dress does not replace the owned tee.
    assert.equal(look.ownedItems.some((i) => i.role === 'one_piece'), false);
  }
});

Deno.test('CTL: no two looks present the same owned set under different occasion labels', () => {
  const tee = candidate({ title: 'Grey tee', category: 'tshirt' });
  const jeans = candidate({ title: 'Blue jeans', category: 'jeans' });
  const boots = candidate({ title: 'Brown boots', category: 'boots' });
  const result = buildCompleteTheLook({ focused: JACKET_FOCUS(), shortlist: [tee, jeans, boots].map((c) => scored(c)) })!;
  const keys = result.looks.map((l) => l.ownedItems.map((i) => i.candidateId).sort().join(','));
  assert.equal(new Set(keys).size, keys.length);
  assert.deepEqual(result.looks.map((l) => l.lookId), result.looks.map((_, i) => `look_${i + 1}`));
});

Deno.test('CTL: missing evidence is EXHAUSTIVE only when the census proves the role absent', () => {
  const tee = candidate({ title: 'White tee', category: 'tshirt' });
  const jeans = candidate({ title: 'Blue jeans', category: 'jeans' });
  const shortlist = [tee, jeans].map((c) => scored(c));
  const exhaustive = buildClosetCensus({ rows: [{ clothing_type: 'tshirt' }, { clothing_type: 'jeans' }], rowCap: CENSUS_ROW_CAP });
  const proven = buildCompleteTheLook({ focused: JACKET_FOCUS(), shortlist, census: exhaustive })!;
  assert.ok(proven.looks.every((l) => l.missingRoles.includes('shoe') && l.missingEvidenceIsExhaustive));

  // The Closet HAS shoes the shortlist did not carry: never "you don't own shoes".
  const withShoes = buildClosetCensus({
    rows: [{ clothing_type: 'tshirt' }, { clothing_type: 'jeans' }, { clothing_type: 'sneakers' }],
    rowCap: CENSUS_ROW_CAP,
  });
  const bounded = buildCompleteTheLook({ focused: JACKET_FOCUS(), shortlist, census: withShoes })!;
  assert.ok(bounded.looks.every((l) => l.missingRoles.includes('shoe') && !l.missingEvidenceIsExhaustive));

  // An unclassifiable row could be a shoe: absence is unproven.
  const unclassified = buildClosetCensus({
    rows: [{ clothing_type: 'tshirt' }, { clothing_type: 'jeans' }, { clothing_type: 'wellies-ish thing' }],
    rowCap: CENSUS_ROW_CAP,
  });
  const unproven = buildCompleteTheLook({ focused: JACKET_FOCUS(), shortlist, census: unclassified })!;
  assert.ok(unproven.looks.every((l) => !l.missingEvidenceIsExhaustive));

  const noCensus = buildCompleteTheLook({ focused: JACKET_FOCUS(), shortlist })!;
  assert.ok(noCensus.looks.every((l) => !l.missingEvidenceIsExhaustive));
});

Deno.test('CTL: no anchor, ambiguous anchor, or unknown role -> null (legacy behaviour kept)', () => {
  const shortlist = [scored(candidate({ title: 'Blue jeans', category: 'jeans' }))];
  assert.equal(
    buildCompleteTheLook({ focused: { evidenceId: null, actorRelationship: 'unknown', candidate: null, resolution: 'none' }, shortlist }),
    null,
  );
  const ambiguous: EliseFocusedItem = { ...JACKET_FOCUS(), resolution: 'closet_text_ambiguous' };
  assert.equal(buildCompleteTheLook({ focused: ambiguous, shortlist }), null);
  assert.equal(buildCompleteTheLook({ focused: scannedFocus('Mystery object', 'gadget'), shortlist }), null);
});

Deno.test('CTL: deterministic and independent of shortlist order', () => {
  const closet = Object.values(defectCloset()).map((c) => scored(c));
  const a = buildCompleteTheLook({ focused: JACKET_FOCUS(), shortlist: closet });
  const b = buildCompleteTheLook({ focused: JACKET_FOCUS(), shortlist: [...closet].reverse() });
  assert.deepEqual(a, b);
});

Deno.test('CTL: owned anchor is reported owned and is never its own pairing', () => {
  const jacket = candidate({ title: 'My leather jacket', category: 'jacket' });
  const tee = candidate({ title: 'White tee', category: 'tshirt' });
  const focus: EliseFocusedItem = { evidenceId: 'ev-1', actorRelationship: 'owned', candidate: jacket, resolution: 'explicit_selected' };
  const result = buildCompleteTheLook({ focused: focus, shortlist: [jacket, tee].map((c) => scored(c)) })!;
  assert.equal(result.anchor.owned, true);
  for (const look of result.looks) {
    assert.equal(look.ownedItems.some((i) => i.candidateId === jacket.candidateId), false);
  }
});

Deno.test('CTL: request phrasing', () => {
  for (const yes of ['Complete the look', 'complete this look please', 'Can you finish my outfit?', 'complete look']) {
    assert.equal(isCompleteTheLookRequest(yes), true, yes);
  }
  for (const no of ['What am I missing?', 'complete the purchase', 'look at this', '']) {
    assert.equal(isCompleteTheLookRequest(no), false, no);
  }
});

Deno.test('CTL: prompt block carries ids/codes only and forbids product claims', () => {
  const closet = Object.values(defectCloset()).map((c) => scored(c));
  const result = buildCompleteTheLook({ focused: JACKET_FOCUS(), shortlist: closet })!;
  const block = buildCompleteTheLookPromptBlock(result, escapePromptData).join('\n');
  assert.ok(block.startsWith('[COMPLETE THE LOOK — GROUNDED]'));
  assert.ok(block.includes('Do not name specific products, prices, merchants, stock or links'));
  for (const title of ['Blue jeans', 'White tee', 'Black chelsea boots']) {
    assert.equal(block.includes(title), false, 'item text must not enter through this block');
  }
});

// ───────────────────────── end-to-end through the pipeline ────────────────────

const ADVICE_ON = {
  adviceIntentsV1: true,
  closetRetrievalV1: true,
  compatibilityScoringV1: true,
  wardrobeGapV1: true,
  purchaseAdviceV1: true,
  multiLookV1: true,
  conciergeV1: true,
};

function dataSource(rows: Record<string, unknown>[]): EliseWardrobeDataSource {
  return {
    listSavedScans: () => Promise.resolve([]),
    listInspirationItems: () => Promise.resolve([]),
    listOwnedRoomItems: () => Promise.resolve([]),
    listClosetItems: (actorId: string) => Promise.resolve(rows.filter((r) => r.user_id === actorId)),
  };
}

function scanEnvelope(title: string, category: string): EliseVisualContextEnvelope {
  return {
    internalContractVersion: 'elise_visual_context_v1',
    requestSource: 'camera',
    focusedEvidenceId: null,
    evidence: [{
      evidenceId: 'ev-scan',
      sourceType: 'current_scan',
      actorRelationship: 'scanned',
      trust: 'server_verified',
      sourceId: null,
      sessionId: null,
      scanId: null,
      itemId: null,
      roomId: null,
      title,
      summary: null,
      category,
      subcategory: null,
      colors: ['black'],
      materials: [],
      silhouette: null,
      styleAttributes: [],
      textureAttributes: [],
      occasionAttributes: [],
      brand: null,
      confidence: null,
      imageReferenceType: 'none',
      canonicalStorageReference: null,
      commerce: null,
    }],
    normalization: {
      receivedCount: 1, acceptedCount: 1, droppedCount: 0, rejectedCount: 0,
      truncatedCount: 0, duplicateCount: 0, warnings: [],
    },
  } as unknown as EliseVisualContextEnvelope;
}

function closetRows() {
  return [
    closetRow({ id: uuid(), title: 'Blue denim jacket', clothingType: 'jacket', color: 'blue' }),
    closetRow({ id: uuid(), title: 'Blue jeans', clothingType: 'jeans', color: 'blue' }),
    closetRow({ id: uuid(), title: 'Beige chinos', clothingType: 'chinos', color: 'beige' }),
    closetRow({ id: uuid(), title: 'White tee', clothingType: 'tshirt', color: 'white' }),
    closetRow({ id: uuid(), title: 'Oxford shirt', clothingType: 'shirt', color: 'blue' }),
    closetRow({ id: uuid(), title: 'White sneakers', clothingType: 'sneakers', color: 'white' }),
    closetRow({ id: uuid(), title: 'Black chelsea boots', clothingType: 'boots', subtype: 'chelsea', color: 'black' }),
    // Another actor's item: must never appear.
    closetRow({ id: uuid(), title: 'Someone else heels', clothingType: 'heels', userId: OTHER }),
  ];
}

Deno.test('PIPELINE: flag OFF is byte-identical to the pre-change pipeline (no key, same looks)', async () => {
  const rows = closetRows();
  const run = (flags: Record<string, boolean>) =>
    runEliseAdvicePipeline({
      message: 'Complete the look',
      actorId: ACTOR,
      envelope: scanEnvelope('Black leather jacket', 'jacket'),
      data: dataSource(rows),
      flags: flags as typeof ADVICE_ON,
    });
  const before = await run(ADVICE_ON);
  const off = await run({ ...ADVICE_ON, completeTheLookV1: false });
  // Latency fields are wall-clock; everything else must match exactly.
  const strip = (r: Awaited<ReturnType<typeof run>>) =>
    JSON.stringify({ ...r, telemetry: { ...r!.telemetry, retrievalLatencyMs: 0, scoringLatencyMs: 0 } });
  assert.equal(strip(off), strip(before));
  assert.equal('completeTheLook' in before!.adviceMetadata, false);
  assert.equal(before!.completeTheLook, null);
  // Pre-existing behaviour this feature changes (DEFECT B42-CTL-02): "complete
  // the look" misses the wardrobe_gap phrase, falls to general advice, and
  // builds no looks at all.
  assert.equal(before!.intent, 'general_style_advice');
  assert.equal(before!.looks, null);
});

Deno.test('PIPELINE: no visual envelope (context normalization OFF) -> flag ON is byte-identical to OFF', async () => {
  const rows = closetRows();
  const run = (flags: Record<string, boolean>) =>
    runEliseAdvicePipeline({
      message: 'Complete the look',
      actorId: ACTOR,
      envelope: null,
      data: dataSource(rows),
      flags: flags as typeof ADVICE_ON,
    });
  const strip = (r: Awaited<ReturnType<typeof run>>) =>
    JSON.stringify({
      ...r,
      telemetry: {
        ...r!.telemetry,
        retrievalLatencyMs: 0,
        scoringLatencyMs: 0,
        flagState: { ...r!.telemetry.flagState, completeTheLookV1: undefined },
        completeTheLookMode: undefined,
        completeTheLookOwnedRefCount: undefined,
        completeTheLookMissingRoleCount: undefined,
      },
    });
  const off = await run(ADVICE_ON);
  const on = await run({ ...ADVICE_ON, completeTheLookV1: true });
  assert.equal(strip(on), strip(off));
  assert.equal(on!.intent, 'general_style_advice');
  assert.equal(on!.completeTheLook, null);
  assert.equal(on!.telemetry.completeTheLookMode, 'none');
});

Deno.test('PIPELINE: multiLookV1 OFF keeps Complete the Look OFF even with its own flag on', async () => {
  const result = await runEliseAdvicePipeline({
    message: 'Complete the look',
    actorId: ACTOR,
    envelope: scanEnvelope('Black leather jacket', 'jacket'),
    data: dataSource(closetRows()),
    flags: { ...ADVICE_ON, multiLookV1: false, completeTheLookV1: true },
  });
  assert.equal(result!.completeTheLook, null);
  assert.equal('completeTheLook' in result!.adviceMetadata, false);
});

Deno.test('PIPELINE: flag ON — scanned jacket gets grounded occasion looks, owned refs are the actor\'s own rows', async () => {
  const rows = closetRows();
  const result = await runEliseAdvicePipeline({
    message: 'Complete the look',
    actorId: ACTOR,
    envelope: scanEnvelope('Black leather jacket', 'jacket'),
    data: dataSource(rows),
    flags: { ...ADVICE_ON, completeTheLookV1: true },
  });
  const ctl = result!.completeTheLook!;
  assert.ok(ctl, 'expected a Complete the Look result');
  assert.equal(ctl.mode, 'wardrobe');
  assert.equal(ctl.anchor.owned, false);
  assert.ok(ctl.looks.length >= 2);

  const actorIds = new Set(rows.filter((r) => r.user_id === ACTOR).map((r) => `closet:${r.id}`));
  const otherIds = new Set(rows.filter((r) => r.user_id === OTHER).map((r) => `closet:${r.id}`));
  for (const look of ctl.looks) {
    for (const item of look.ownedItems) {
      assert.ok(actorIds.has(item.candidateId), 'owned ref must be one of the actor\'s rows');
      assert.equal(otherIds.has(item.candidateId), false);
      assert.notEqual(item.role, 'outer');
    }
  }

  // Released-client projection: every candidateId resolves to a recommendation card.
  const recIds = new Set(result!.adviceMetadata.recommendations.map((r) => r.candidateId));
  for (const look of result!.looks ?? []) {
    assert.ok(['casual', 'smart_casual', 'evening'].includes(look.label));
    for (const id of look.candidateIds) assert.ok(recIds.has(id), `${id} has no recommendation card`);
  }
  assert.deepEqual(result!.adviceMetadata.completeTheLook, ctl);
  assert.ok(result!.promptBlock.includes('[COMPLETE THE LOOK — GROUNDED]'));
  assert.equal(result!.promptBlock.includes('[MULTI LOOK — GROUNDED]'), false);
  assert.equal(result!.telemetry.completeTheLookMode, 'wardrobe');
  assert.ok((result!.telemetry.completeTheLookOwnedRefCount ?? 0) > 0);
});

Deno.test('PIPELINE: flag ON — empty Closet gives generic looks, no ownership, no look cards', async () => {
  const result = await runEliseAdvicePipeline({
    message: 'Complete the look',
    actorId: ACTOR,
    envelope: scanEnvelope('Black leather jacket', 'jacket'),
    data: dataSource([]),
    flags: { ...ADVICE_ON, completeTheLookV1: true },
  });
  assert.equal(result!.completeTheLook!.mode, 'generic');
  assert.deepEqual(result!.looks, []);
  assert.ok(result!.promptBlock.includes('general styling ideas'));
  assert.equal(result!.telemetry.completeTheLookMode, 'generic');
});

Deno.test('PIPELINE: flag ON but a non-look request is untouched', async () => {
  const flagsOn = { ...ADVICE_ON, completeTheLookV1: true };
  const input = {
    message: 'Should I buy this?',
    actorId: ACTOR,
    envelope: scanEnvelope('Black leather jacket', 'jacket'),
    data: dataSource(closetRows()),
  };
  const on = await runEliseAdvicePipeline({ ...input, flags: flagsOn });
  assert.equal(on!.completeTheLook, null);
  assert.equal('completeTheLook' in on!.adviceMetadata, false);
  assert.equal(on!.telemetry.completeTheLookMode, 'none');
});

Deno.test('CONFIG: ELISE_COMPLETE_THE_LOOK_V1_ENABLED defaults OFF and parses true', () => {
  const off = readEliseBackendConfig({ get: () => undefined });
  assert.equal(off.flags.completeTheLookV1, false);
  const on = readEliseBackendConfig({ get: (k: string) => (k === 'ELISE_COMPLETE_THE_LOOK_V1_ENABLED' ? 'true' : undefined) });
  assert.equal(on.flags.completeTheLookV1, true);
});

// ───────────── hostile: possessive ownership claims in generated prose ─────────

async function ctlTurn(rows: Record<string, unknown>[]) {
  return await runEliseAdvicePipeline({
    message: 'Complete the look',
    actorId: ACTOR,
    envelope: scanEnvelope('Black leather jacket', 'jacket'),
    data: dataSource(rows),
    flags: { ...ADVICE_ON, completeTheLookV1: true },
  });
}

function smallCloset() {
  return [
    closetRow({ id: uuid(), title: 'Blue jeans', clothingType: 'jeans', color: 'blue' }),
    closetRow({ id: uuid(), title: 'White tee', clothingType: 'tshirt', color: 'white' }),
    closetRow({ id: uuid(), title: 'White sneakers', clothingType: 'sneakers', color: 'white' }),
  ];
}

Deno.test('DEFECT B42-CTL-05 (pre-existing): the default guard keeps possessive claims about garments never owned', async () => {
  const r = (await ctlTurn(smallCloset()))!;
  const v = enforceOwnershipProseSafety({
    text: 'Pair it with your black heels for evening.',
    shortlist: r.shortlist,
    focus: r.focused,
    neutralFallback: '[neutral]',
  });
  // Characterises the live gap that possessiveClaims closes on Complete the Look turns.
  assert.equal(v.conflictDetected, false);
});

Deno.test('GUARD (possessiveClaims): unowned possessed garments are removed; owned ones and non-garment possessives stay', async () => {
  const r = (await ctlTurn(smallCloset()))!;
  const guard = (text: string) =>
    enforceOwnershipProseSafety({
      text,
      shortlist: r.shortlist,
      focus: r.focused,
      possessiveClaims: true,
      neutralFallback: '[neutral]',
    });
  for (const unsupported of [
    'Pair it with your black heels for evening.',
    'Add your brown loafers.',
    'Your silk blouse would work here.',
    'Grab your clutch.',
    // The anchor was SCANNED, not owned.
    'Wear your new leather jacket open.',
  ]) {
    assert.equal(guard(unsupported).conflictDetected, true, unsupported);
  }
  for (const supported of [
    'Wear it with your white sneakers and blue jeans.',
    'Your white tee keeps it simple.',
    'Complete your look with a slim black belt.',
    // Only "look" stops this span before the garment noun.
    'Elevate your look instantly: black heels finish it.',
    'This suits your style.',
    'A leather jacket like this works with your outfit.',
  ]) {
    assert.equal(guard(supported).conflictDetected, false, supported);
    assert.equal(guard(supported).safeText, supported);
  }
  const mixed = guard('Wear it with your blue jeans. Add your black heels. Want to see some options?');
  assert.equal(mixed.safeText, 'Wear it with your blue jeans. Want to see some options?');
  assert.deepEqual(mixed.conflictCodes, ['unsupported_owned_heel']);
});

Deno.test('GUARD (possessiveClaims): an empty Closet licenses no possessive garment at all', async () => {
  const r = (await ctlTurn([]))!;
  assert.equal(r.completeTheLook!.mode, 'generic');
  const v = enforceOwnershipProseSafety({
    text: 'Wear it with your jeans. A white tee and clean sneakers would work.',
    shortlist: r.shortlist,
    focus: r.focused,
    possessiveClaims: true,
    neutralFallback: '[neutral]',
  });
  assert.equal(v.safeText, 'A white tee and clean sneakers would work.');
});

const HANDLER = Deno.readTextFileSync(new URL('./index.ts', import.meta.url));

Deno.test('WIRING: on Complete the Look turns the guard always runs and checks possessives; otherwise unchanged', () => {
  assert.match(HANDLER, /adviceCompleteTheLookForProseSafety = adviceResult\.completeTheLook !== null;/);
  assert.match(
    HANDLER,
    /adviceShortlistForProseSafety\.length > 0 \|\|\n\s+proseSafetyOwnedFocus \|\|\n\s+adviceCompleteTheLookForProseSafety\n/,
  );
  assert.match(HANDLER, /\.\.\.\(adviceCompleteTheLookForProseSafety \? \{ possessiveClaims: true \} : \{\}\),/);
  assert.equal((HANDLER.match(/possessiveClaims/g) ?? []).length, 1);
  // Reset on the fail-open path so a failed turn never inherits the previous one.
  assert.match(HANDLER, /adviceFocusForProseSafety = null;\n\s+adviceCompleteTheLookForProseSafety = false;/);
});
