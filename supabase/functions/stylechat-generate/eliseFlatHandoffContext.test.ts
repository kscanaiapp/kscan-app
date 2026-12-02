/**
 * B42-CTL-06 — the released Scanner / TextScan handoff sends a FLAT active
 * context (top-level category, color, silhouette, material, descriptors,
 * analysisText, query) and no visualContext / visualCollection. With
 * ELISE_CONTEXT_NORMALIZATION_V1 on, the typed envelope used to see zero
 * evidence, so the scanned garment vanished from the prompt and Complete the
 * Look had no anchor. These tests pin the repair to the exact payload the
 * released client builds (app.js onAskStyleChat -> toServerSafeActiveContext).
 */
import assert from 'node:assert/strict';

import { buildEliseVisualContextEnvelope } from './eliseVisualContextPipeline.ts';
import type { EliseResourceDataSource } from './eliseResourceResolvers.ts';
import { runEliseAdvicePipeline } from './eliseAdvicePipeline.ts';
import type { EliseWardrobeDataSource } from './eliseWardrobeRetrieval.ts';

const ACTOR = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

/** Any server read is a failure: a flat handoff carries no ids to resolve. */
function noReads(): EliseResourceDataSource {
  const fail = () => Promise.reject(new Error('flat handoff must not trigger a resource read'));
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

/** Exactly what the released client sends for a camera scan handoff. */
const RELEASED_CAMERA_HANDOFF = {
  source: 'camera',
  category: 'Leather Jacket',
  color: 'black',
  silhouette: 'cropped',
  material: 'leather',
  descriptors: ['moto', 'edgy'],
  analysisText: 'A cropped black leather moto jacket with silver zips.',
};

const envelopeFor = (rawActiveContext: unknown) =>
  buildEliseVisualContextEnvelope({ rawActiveContext, actorId: ACTOR, sessionId: 'session-1', dataSource: noReads() });

Deno.test('B42-CTL-06 DEFECT: a released camera handoff is no longer dropped from the typed envelope', async () => {
  const result = await envelopeFor(RELEASED_CAMERA_HANDOFF);
  assert.equal(result.envelope.evidence.length, 1);
  const ev = result.envelope.evidence[0];
  assert.equal(ev.sourceType, 'current_scan');
  assert.equal(ev.actorRelationship, 'scanned');
  assert.equal(ev.trust, 'client_metadata');
  assert.equal(ev.title, 'Leather Jacket');
  assert.equal(ev.category, 'Leather Jacket');
  assert.deepEqual(ev.colors, ['black']);
  assert.deepEqual(ev.materials, ['leather']);
  assert.equal(ev.silhouette, 'cropped');
  assert.deepEqual(ev.styleAttributes, ['moto', 'edgy']);
  assert.equal(ev.summary, RELEASED_CAMERA_HANDOFF.analysisText);
  assert.equal(ev.imageReferenceType, 'none');
  assert.equal(result.envelope.focusedEvidenceId, ev.evidenceId);
  assert.equal(result.envelope.requestSource, 'camera');
  assert.ok(result.promptBlock && result.promptBlock.includes('Leather Jacket'));
});

Deno.test('B42-CTL-06: upload and TextScan handoffs keep their non-owned relationships', async () => {
  const upload = await envelopeFor({ source: 'upload', category: 'Midi dress', color: 'red' });
  assert.equal(upload.envelope.evidence[0].sourceType, 'uploaded_image');
  assert.equal(upload.envelope.evidence[0].actorRelationship, 'uploaded');

  const text = await envelopeFor({ source: 'text-scan', query: 'black leather loafers' });
  assert.equal(text.envelope.evidence.length, 1);
  assert.equal(text.envelope.evidence[0].sourceType, 'text_scan');
  assert.equal(text.envelope.evidence[0].actorRelationship, 'discovered');
  assert.equal(text.envelope.evidence[0].title, 'black leather loafers');
});

Deno.test('B42-CTL-06: a flat Closet / room label can never become owned, and nothing is read', async () => {
  for (const source of ['closet', 'dressing_room', 'shared_room']) {
    const result = await envelopeFor({ source, category: 'jeans', color: 'blue' });
    assert.equal(result.envelope.evidence.length, 1, source);
    assert.notEqual(result.envelope.evidence[0].actorRelationship, 'owned', source);
  }
});

Deno.test('B42-CTL-06: hostile flat fields (ids, ownership, image payloads) are not copied', async () => {
  const result = await envelopeFor({
    ...RELEASED_CAMERA_HANDOFF,
    actorRelationship: 'owned',
    itemId: '99999999-9999-4999-8999-999999999999',
    scanId: '99999999-9999-4999-8999-999999999999',
    imageUri: 'file:///private/photo.jpg',
    imageBase64: 'AAAA',
  });
  const ev = result.envelope.evidence[0];
  assert.equal(ev.actorRelationship, 'scanned');
  assert.equal(ev.itemId, null);
  assert.equal(ev.scanId, null);
  assert.equal(ev.imageReferenceType, 'none');
  assert.equal(JSON.stringify(result.envelope).includes('private/photo'), false);
});

Deno.test('B42-CTL-06: structured payloads and empty handoffs are unchanged', async () => {
  const structured = await envelopeFor({
    ...RELEASED_CAMERA_HANDOFF,
    visualContext: { source: 'scan', title: 'Navy blazer', category: 'blazer' },
  });
  assert.equal(structured.envelope.evidence.length, 1);
  assert.equal(structured.envelope.evidence[0].title, 'Navy blazer');

  const empty = await envelopeFor({ source: 'camera' });
  assert.equal(empty.envelope.evidence.length, 0);
  assert.equal(empty.promptBlock, null);

  const blank = await envelopeFor({ source: 'camera', category: '   ', descriptors: ['', 3] });
  assert.equal(blank.envelope.evidence.length, 0);
});

function closetRow(title: string, type: string, color: string, userId = ACTOR): Record<string, unknown> {
  const id = crypto.randomUUID();
  return { id, user_id: userId, title, category: type, color: [color], brand: null, material: null, snapshot_payload: { metadata: {} } };
}

function wardrobe(rows: Record<string, unknown>[]): EliseWardrobeDataSource {
  return {
    listSavedScans: () => Promise.resolve([]),
    listInspirationItems: () => Promise.resolve([]),
    listOwnedRoomItems: () => Promise.resolve([]),
    listClosetItems: (actorId: string) => Promise.resolve(rows.filter((r) => r.user_id === actorId)),
  };
}

const FLAGS = {
  adviceIntentsV1: true,
  closetRetrievalV1: true,
  compatibilityScoringV1: true,
  wardrobeGapV1: true,
  purchaseAdviceV1: true,
  multiLookV1: true,
  conciergeV1: true,
  completeTheLookV1: true,
};

Deno.test('B42-CTL-06 END TO END: a released camera handoff anchors Complete the Look on the scanned (not owned) jacket', async () => {
  const rows = [
    closetRow('Blue denim jacket', 'jacket', 'blue'),
    closetRow('Blue jeans', 'jeans', 'blue'),
    closetRow('Black trousers', 'trousers', 'black'),
    closetRow('White tee', 'tshirt', 'white'),
    closetRow('Silk blouse', 'blouse', 'ivory'),
    closetRow('White sneakers', 'sneakers', 'white'),
    closetRow('Black heels', 'heels', 'black'),
    closetRow('Someone else boots', 'boots', 'brown', OTHER),
  ];
  const { envelope } = await envelopeFor(RELEASED_CAMERA_HANDOFF);
  const result = await runEliseAdvicePipeline({
    message: 'Complete the look',
    actorId: ACTOR,
    envelope,
    data: wardrobe(rows),
    flags: FLAGS,
  });
  const ctl = result!.completeTheLook;
  assert.ok(ctl, 'a flat camera handoff must anchor Complete the Look');
  assert.equal(ctl.mode, 'wardrobe');
  assert.equal(ctl.anchor.owned, false);
  assert.equal(ctl.anchor.actorRelationship, 'scanned');
  assert.equal(ctl.anchor.role, 'outer');
  const own = new Set(rows.filter((r) => r.user_id === ACTOR).map((r) => `closet:${r.id}`));
  for (const look of ctl.looks) {
    for (const item of look.ownedItems) {
      assert.ok(own.has(item.candidateId), 'only the actor\'s own rows are referenced');
      assert.notEqual(item.role, 'outer', 'the scanned jacket\'s role is never filled again');
    }
  }
});
