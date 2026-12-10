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
