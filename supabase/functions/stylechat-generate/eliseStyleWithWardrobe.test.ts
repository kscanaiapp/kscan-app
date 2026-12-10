/**
 * VTO 2.1 "Style with my wardrobe" (server half).
 *
 * The mobile client pre-fills STYLE_WITH_MY_WARDROBE_PROMPT into a fresh Elise
 * conversation bound to ONE commerce product, sent as `commerce_product`
 * evidence. These tests pin:
 *   - the server accepts that exact payload through the EXISTING envelope
 *     pipeline, labels the product 'discovered' (never owned), and reads no row;
 *   - with ELISE_STYLE_WITH_WARDROBE_V1 the fixed request reaches the existing
 *     Complete the Look path around the product, built only from the actor's
 *     owned Closet rows;
 *   - flag OFF the request is classified exactly as before (no looks);
 *   - the new flag cannot bypass the existing CTL / multi-look / envelope gates.
 */
import assert from 'node:assert/strict';

import { buildEliseVisualContextEnvelope } from './eliseVisualContextPipeline.ts';
import type { EliseResourceDataSource } from './eliseResourceResolvers.ts';
import { runEliseAdvicePipeline } from './eliseAdvicePipeline.ts';
import type { EliseWardrobeDataSource } from './eliseWardrobeRetrieval.ts';
import {
  isCommerceProductAnchored,
  isCompleteTheLookRequest,
  isStyleWithMyWardrobeRequest,
  STYLE_WITH_MY_WARDROBE_PROMPT,
} from './eliseCompleteTheLook.ts';
import { readEliseBackendConfig } from './eliseConfig.ts';

const ACTOR = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

function noReads(): EliseResourceDataSource {
  const fail = () => Promise.reject(new Error('a commerce anchor must not trigger a resource read'));
  return {
    fetchUserClosetItem: fail,
    fetchSavedScan: fail,
    fetchInspirationItem: fail,
    fetchClosetItem: fail,
    fetchDressingRoom: fail,
    fetchDressingRoomItem: fail,
    fetchSharedRoomAccess: fail,
  } as unknown as EliseResourceDataSource;
}

/** Exactly what the mobile client sends (eliseProductStylingHandoff.ts). */
const CLIENT_COMMERCE_ANCHOR = {
  source: 'commerce',
  visualCollection: {
    evidence: [{
      id: 'product-anchor',
      order: 1,
      source: 'upload',
      sourceType: 'commerce_product',
      title: 'Black leather jacket',
      category: 'jacket',
      brand: 'Acme',
      commerce: { productId: 'prod-123', retailerName: 'Example Store' },
    }],
    focusEvidenceId: 'product-anchor',
  },
};

let seq = 0;
const uuid = () => `a0000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;

function closetRow(title: string, clothingType: string, color: string, userId = ACTOR) {
  return {
    id: uuid(),
    user_id: userId,
    title,
    category: clothingType,
    color: [color],
    brand: null,
    material: null,
    snapshot_payload: { metadata: { subcategory: null } },
  };
}

function closetRows() {
  return [
    closetRow('Blue jeans', 'jeans', 'blue'),
    closetRow('White tee', 'tshirt', 'white'),
    closetRow('Oxford shirt', 'shirt', 'blue'),
    closetRow('White sneakers', 'sneakers', 'white'),
    closetRow('Black chelsea boots', 'boots', 'black'),
    closetRow('Someone else heels', 'heels', 'black', OTHER),
  ];
}

function dataSource(rows: Record<string, unknown>[]): EliseWardrobeDataSource {
  return {
    listSavedScans: () => Promise.resolve([]),
    listInspirationItems: () => Promise.resolve([]),
    listOwnedRoomItems: () => Promise.resolve([]),
    listClosetItems: (actorId: string) => Promise.resolve(rows.filter((r) => r.user_id === actorId)),
  };
}

const ADVICE_ON = {
  adviceIntentsV1: true,
  closetRetrievalV1: true,
  compatibilityScoringV1: true,
  wardrobeGapV1: true,
  purchaseAdviceV1: true,
  multiLookV1: true,
  conciergeV1: true,
  completeTheLookV1: true,
};

async function commerceEnvelope() {
  const result = await buildEliseVisualContextEnvelope({
    rawActiveContext: CLIENT_COMMERCE_ANCHOR,
    actorId: ACTOR,
    sessionId: 'session-1',
    dataSource: noReads(),
  });
  return result.envelope;
}

Deno.test('MATCHER: the fixed prompt is recognised; it is NOT a Complete the Look phrase', () => {
  assert.equal(STYLE_WITH_MY_WARDROBE_PROMPT, 'Show me how I could style this with clothing I already own.');
  assert.equal(isStyleWithMyWardrobeRequest(STYLE_WITH_MY_WARDROBE_PROMPT), true);
  assert.equal(isCompleteTheLookRequest(STYLE_WITH_MY_WARDROBE_PROMPT), false);
  for (const edited of [
    'How could I style this with clothes I have?',
    'style it with what I already own please',
    'Can you style this with the pieces that I own',
  ]) {
    assert.equal(isStyleWithMyWardrobeRequest(edited), true, edited);
  }
  for (const other of [
    'Do I already own something similar?',
    'Show me similar items to buy',
    'style this for a wedding',
    '',
  ]) {
    assert.equal(isStyleWithMyWardrobeRequest(other), false, other);
  }
  assert.equal(isStyleWithMyWardrobeRequest(undefined as unknown as string), false);
});

Deno.test('ENVELOPE: the client commerce anchor is accepted as discovered, never owned, with no row read', async () => {
  const envelope = await commerceEnvelope();
  assert.equal(envelope.evidence.length, 1);
  const ev = envelope.evidence[0];
  assert.equal(ev.sourceType, 'commerce_product');
  assert.equal(ev.actorRelationship, 'discovered');
  assert.notEqual(ev.trust, 'server_verified');
  assert.equal(ev.commerce?.productId, 'prod-123');
  assert.equal(ev.commerce?.purchaseUrlPresent, false);
  assert.equal(envelope.focusedEvidenceId, ev.evidenceId);
});

Deno.test('ENVELOPE: a client ownership claim on the commerce anchor is ignored', async () => {
  const claimed = structuredClone(CLIENT_COMMERCE_ANCHOR) as typeof CLIENT_COMMERCE_ANCHOR;
  (claimed.visualCollection.evidence[0] as Record<string, unknown>).actorRelationship = 'owned';
  const result = await buildEliseVisualContextEnvelope({
    rawActiveContext: claimed, actorId: ACTOR, sessionId: 'session-1', dataSource: noReads(),
  });
  assert.equal(result.envelope.evidence[0].actorRelationship, 'discovered');
});

Deno.test('PIPELINE: flag ON -> the fixed request builds Complete the Look around the product from OWNED Closet rows only', async () => {
  const rows = closetRows();
  const result = await runEliseAdvicePipeline({
    message: STYLE_WITH_MY_WARDROBE_PROMPT,
    actorId: ACTOR,
    envelope: await commerceEnvelope(),
    data: dataSource(rows),
    flags: { ...ADVICE_ON, styleWithWardrobeV1: true },
  });
  assert.equal(result!.intent, 'build_outfit');
  const ctl = result!.completeTheLook!;
  assert.ok(ctl, 'Complete the Look result expected');
  assert.equal(ctl.anchor.owned, false);
  assert.equal(ctl.anchor.actorRelationship, 'discovered');
  assert.ok(ctl.looks.length > 0 && ctl.looks.length <= 3);
  const ownIds = new Set(rows.filter((r) => r.user_id === ACTOR).map((r) => `closet:${r.id}`));
  for (const look of ctl.looks) {
    for (const item of look.ownedItems) assert.ok(ownIds.has(item.candidateId), item.candidateId);
  }
  // The other actor's row never appears.
  const foreign = rows.find((r) => r.user_id === OTHER)!;
  assert.equal(JSON.stringify(ctl).includes(String(foreign.id)), false);
  // The client contract is present on the advice metadata.
  const meta = result!.adviceMetadata as Record<string, unknown>;
  assert.equal((meta.completeTheLook as Record<string, unknown>).contractVersion, 'elise_complete_the_look_v1');
});

Deno.test('PIPELINE: flag OFF -> the fixed request is classified exactly as before (no Complete the Look)', async () => {
  const rows = closetRows();
  const run = (flags: Record<string, boolean>) =>
    runEliseAdvicePipeline({
      message: STYLE_WITH_MY_WARDROBE_PROMPT,
      actorId: ACTOR,
      envelope: null,
      data: dataSource(rows),
      flags: flags as typeof ADVICE_ON,
    });
  const envelope = await commerceEnvelope();
  const off = await runEliseAdvicePipeline({
    message: STYLE_WITH_MY_WARDROBE_PROMPT, actorId: ACTOR, envelope, data: dataSource(rows), flags: ADVICE_ON,
  });
  const explicitOff = await runEliseAdvicePipeline({
    message: STYLE_WITH_MY_WARDROBE_PROMPT, actorId: ACTOR, envelope, data: dataSource(rows),
    flags: { ...ADVICE_ON, styleWithWardrobeV1: false },
  });
  assert.notEqual(off!.intent, 'build_outfit');
  assert.equal(off!.completeTheLook, null);
  assert.equal(explicitOff!.intent, off!.intent);
  assert.equal(explicitOff!.completeTheLook, null);
  // No anchoring envelope -> the new flag changes nothing either.
  const noEnvelope = await run({ ...ADVICE_ON, styleWithWardrobeV1: true });
  assert.equal(noEnvelope!.completeTheLook, null);
});

Deno.test('PIPELINE: the new flag cannot bypass the Complete the Look or multi-look gates', async () => {
  const rows = closetRows();
  const envelope = await commerceEnvelope();
  for (const gate of ['completeTheLookV1', 'multiLookV1'] as const) {
    const result = await runEliseAdvicePipeline({
      message: STYLE_WITH_MY_WARDROBE_PROMPT, actorId: ACTOR, envelope, data: dataSource(rows),
      flags: { ...ADVICE_ON, styleWithWardrobeV1: true, [gate]: false },
    });
    assert.equal(result!.completeTheLook, null, gate);
  }
});

Deno.test('CONFIG: both VTO 2.1 Elise flags default OFF and read only their own env names', () => {
  const off = readEliseBackendConfig({ get: () => undefined } as unknown as Parameters<typeof readEliseBackendConfig>[0]);
  assert.equal(off.flags.styleWithWardrobeV1, false);
  assert.equal(off.flags.vtoReplacementIntentV1, false);
  const on = readEliseBackendConfig({
    get: (name: string) =>
      name === 'ELISE_STYLE_WITH_WARDROBE_V1_ENABLED' || name === 'ELISE_VTO_REPLACEMENT_INTENT_V1_ENABLED'
        ? 'true'
        : undefined,
  } as unknown as Parameters<typeof readEliseBackendConfig>[0]);
  assert.equal(on.flags.styleWithWardrobeV1, true);
  assert.equal(on.flags.vtoReplacementIntentV1, true);
  assert.equal(on.flags.completeTheLookV1, false);
});

// ── Repair A: natural-language routing matrix ───────────────────────────────

/** Management's required natural variations (Build 42 VTO 2.1 closeout §3). */
const NATURAL_POSITIVES = [
  'Show me how I could style this with clothing I already own.',
  'How can I style this with my Closet?',
  'What goes with this from my wardrobe?',
  'Build an outfit around this using my clothes.',
  'What do I already own that goes with this?',
  'Can you put together three looks with this?',
  'Style this for work using pieces I already have.',
  'What can I wear with this from my Closet?',
  'Build me a casual outfit around this using my wardrobe.',
  // further rewordings, not a whitelist
  'how would i pair it with stuff i have',
  'Give me 3 looks featuring this',
  'Love this! How do I wear it with my own clothes?',
];

/** Must keep their pre-existing route: owned alternative, generic advice,
 *  unrelated Closet questions, discovery, replacement, other occasions. */
const NATURAL_NEGATIVES = [
  'Do I already own something similar?',
  'Do I already own a jacket similar to this?',
  'What in my closet is the same as this?',
  'Find me a cheaper alternative to this from my wardrobe',
  'Is this jacket warm enough for winter?',
  'What colors are trending this season?',
  'How many items are in my closet?',
  'Remove this from my wardrobe',
  'Where can I buy this in black?',
  'Should I buy this or wear something from my closet?',
  'Swap the trousers for something from my closet',
  'Replace the top with a different one from my wardrobe',
  'Build an outfit for my wedding',
  'Build an outfit using my clothes',
  'Show me similar items to buy',
  'style this for a wedding',
  'Style this without using my closet',
  'I wore this yesterday. Can you show me my closet?',
  '',
];

/** Ambiguous: no owned-clothing reference and no look composition -> NOT
 *  rerouted; the existing classifier keeps them (style_current_item etc.). */
const NATURAL_AMBIGUOUS = [
  'What goes with this?',
  'Style this',
  'How should I wear it?',
  'Is this my style?',
];

Deno.test('MATCHER (repair A): natural positives are recognised -- not an exact-phrase list', () => {
  for (const text of NATURAL_POSITIVES) assert.equal(isStyleWithMyWardrobeRequest(text), true, text);
});

Deno.test('MATCHER (repair A): conflicting intents and unrelated questions are NOT hijacked', () => {
  for (const text of NATURAL_NEGATIVES) assert.equal(isStyleWithMyWardrobeRequest(text), false, text);
});

Deno.test('MATCHER (repair A): ambiguous requests stay with the existing classifier', () => {
  for (const text of NATURAL_AMBIGUOUS) assert.equal(isStyleWithMyWardrobeRequest(text), false, text);
});

Deno.test('MATCHER (repair A): the product, the styling and the wardrobe must be in ONE sentence', () => {
  assert.equal(isStyleWithMyWardrobeRequest('I like this. Show me my closet.'), false);
  assert.equal(isStyleWithMyWardrobeRequest('My wardrobe is big. How should I style it?'), false);
  assert.equal(isStyleWithMyWardrobeRequest('x'.repeat(700) + ' style this with my closet'), false, 'bounded input');
});

Deno.test('ANCHOR (repair A): only a focused, discovered commerce product anchors the wardrobe route', async () => {
  const envelope = await commerceEnvelope();
  assert.equal(isCommerceProductAnchored(envelope), true);
  assert.equal(isCommerceProductAnchored(null), false);
  assert.equal(isCommerceProductAnchored({ ...envelope, focusedEvidenceId: null }), false);
  assert.equal(isCommerceProductAnchored({ ...envelope, focusedEvidenceId: 'other' }), false);
  const owned = { ...envelope, evidence: envelope.evidence.map((e) => ({ ...e, actorRelationship: 'owned' as const })) };
  assert.equal(isCommerceProductAnchored(owned), false, 'an owned piece is not a prospective product');
  const upload = {
    ...envelope,
    evidence: envelope.evidence.map((e) => ({ ...e, sourceType: 'upload' as unknown as typeof e.sourceType })),
  };
  assert.equal(isCommerceProductAnchored(upload), false, 'a photo is not a commerce product');
});

/** One fixed Closet fixture so flag-ON/OFF comparisons see identical rows. */
const MATRIX_ROWS = closetRows();

async function pipelineIntent(message: string, opts: { flag: boolean; envelope: unknown }) {
  const result = await runEliseAdvicePipeline({
    message,
    actorId: ACTOR,
    envelope: opts.envelope as Awaited<ReturnType<typeof commerceEnvelope>> | null,
    data: dataSource(MATRIX_ROWS),
    flags: { ...ADVICE_ON, styleWithWardrobeV1: opts.flag },
  });
  return { intent: result!.intent, ctl: result!.completeTheLook };
}

Deno.test('PIPELINE (repair A): every natural positive reaches the EXISTING Complete the Look route when anchored', async () => {
  const envelope = await commerceEnvelope();
  for (const text of NATURAL_POSITIVES) {
    const routed = await pipelineIntent(text, { flag: true, envelope });
    assert.equal(routed.intent, 'build_outfit', text);
    assert.ok(routed.ctl && routed.ctl.looks.length > 0 && routed.ctl.looks.length <= 3, text);
    assert.equal(routed.ctl!.anchor.owned, false, text);
  }
});

Deno.test('PIPELINE (repair A): negatives and ambiguous requests are classified exactly as with the flag OFF', async () => {
  const envelope = await commerceEnvelope();
  for (const text of [...NATURAL_NEGATIVES, ...NATURAL_AMBIGUOUS].filter(Boolean)) {
    const on = await pipelineIntent(text, { flag: true, envelope });
    const off = await pipelineIntent(text, { flag: false, envelope });
    assert.equal(on.intent, off.intent, text);
    assert.equal(Boolean(on.ctl), Boolean(off.ctl), text);
  }
});

Deno.test('PIPELINE (repair A): flag OFF or missing/non-commerce anchor -> released behaviour for every positive', async () => {
  const envelope = await commerceEnvelope();
  const owned = { ...envelope, evidence: envelope.evidence.map((e) => ({ ...e, actorRelationship: 'owned' as const })) };
  for (const text of NATURAL_POSITIVES) {
    const off = await pipelineIntent(text, { flag: false, envelope });
    const noAnchor = await pipelineIntent(text, { flag: true, envelope: null });
    const notCommerce = await pipelineIntent(text, { flag: true, envelope: owned });
    // With the flag on but no valid anchor, the wardrobe route adds nothing:
    // the turn routes exactly as it would with the flag off.
    const offNoAnchor = await pipelineIntent(text, { flag: false, envelope: null });
    assert.equal(noAnchor.intent, offNoAnchor.intent, text);
    assert.equal(Boolean(noAnchor.ctl), Boolean(offNoAnchor.ctl), text);
    const offOwned = await pipelineIntent(text, { flag: false, envelope: owned });
    assert.equal(notCommerce.intent, offOwned.intent, text);
    // Flag OFF is byte-for-byte the released pipeline (flag absent entirely).
    const released = await runEliseAdvicePipeline({
      message: text, actorId: ACTOR, envelope, data: dataSource(MATRIX_ROWS), flags: ADVICE_ON,
    });
    assert.equal(off.intent, released!.intent, text);
    assert.equal(JSON.stringify(off.ctl), JSON.stringify(released!.completeTheLook), text);
  }
});
