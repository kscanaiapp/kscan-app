'use strict';

/**
 * CX-14: Scanner and Closet file skirts under the broad group "dress". A skirt
 * must never be offered, or sent, as a full-dress try-on.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { runModule } = require('./helpers/componentRenderer');
const actor = require('../services/actorContext');

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ITEM = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const eligibility = runModule('services/vto/vtoEligibility.ts', {});

function harness({ entry = null, response = { data: null, error: null } } = {}) {
  actor.__resetActorContextForTests(); actor.advanceActorEpoch(A);
  let queries = 0;
  const chain = { select: () => chain, eq: () => chain, is: () => chain, maybeSingle: async () => { queries += 1; return response; } };
  const owned = runModule('services/vto/vtoOwnedGarment.ts', {
    '../supabaseClient': { supabase: { from: () => chain } },
    '../actorScope': runModule('services/actorScope.ts', { './actorContext': actor }),
    './vtoEligibility': eligibility,
    '../closet/closetSyncStore': { getClosetSyncEntry: async () => entry },
  });
  return { owned, queries: () => queries };
}
const closet = (category, subtype = null, title = 'Closet item', clothingType = null, updatedAt = '2026-12-26T10:00:00Z') => ({
  id: 'local', title, category, subtype, clothingType, updatedAt, brand: null, imageUri: 'file:///g.jpg', thumbnailUri: null,
});
const SYNCED = { serverId: ITEM, mediaState: 'ready', state: 'synced', syncedLocalUpdatedAt: '2026-12-26T10:00:00Z' };
const row = (category, subtype = null, title = 'Closet item') => ({
  data: { id: ITEM, user_id: A, title, category, clothing_type: null, subtype, media_status: 'ready', deleted_at: null }, error: null,
});

// The same table the Edge Function test uses (vtoOwnedGarment.test.ts).
const ROLES = [
  ['scanned skirt', closet('dress', 'denim skirt', 'Denim Skirt'), 'skirt'],
  ['scanned skirt with a dress clothing type', closet('dress', 'mini skirt', undefined, 'Dress'), 'skirt'],
  ['skort', closet('Dresses', 'tennis skort'), 'skirt'],
  ['older skirt named only by its title', closet('dress', null, 'Pleated Midi Skirt'), 'skirt'],
  ['skirt filed as a bottom', closet('bottom', 'denim skirt'), 'skirt'],
  ['older record that names nothing', closet('dress', null, 'Summer favourite'), ''],
  ['record with no title', closet('dresses'), ''],
  ['two-piece skirt suit', closet('dress', 'skirt suit'), ''],
  ['name that contradicts the group', closet('dress', 'silk blouse'), ''],
  ['dress corrected to a bottom by the customer', closet('bottoms', 'slip dress'), ''],
  ['dress corrected to a top by the customer', closet('Tops', 'slip dress'), ''],
  ['skirts and dresses group', closet('Skirts & Dresses'), ''],
  ['scanned dress', closet('dress', 'wrap dress', 'Wrap Dress'), 'dress'],
  ['blazer dress', closet('dress', 'blazer dress'), 'dress'],
  ['gown', closet('dress', 'evening gown'), 'dress'],
  ['shirtdress', closet('dress', 'linen shirtdress'), 'dress'],
  ['skirted dress', closet('dress', 'full skirt dress'), 'dress'],
  ['dress named only by its title', closet('dress', null, 'Blue summer dress'), 'dress'],
  ['dress named by its own category', closet('Maxi dress'), 'dress'],
  ['dress with no group', closet(null, 'wrap dress'), 'dress'],
  ['jumpsuit', closet('dress', 'denim jumpsuit'), 'dress'],
  ['top', closet('top', 'silk blouse'), 'top'],
  ['jeans', closet('bottom', 'straight jeans'), 'pants'],
  ['coat', closet('outerwear', 'trench coat'), 'outerwear'],
  ['blazer', closet('blazer', 'wool blazer'), 'blazer'],
];
for (const [name, item, expected] of ROLES) {
  test(`CX-14 app garment role: ${name} -> ${expected || 'unclear'}`, () => {
    assert.equal(harness().owned.ownedClosetVtoCategory(item), expected);
  });
}

test('CX-14 a skirt is never eligible with the categories try-on supports today', async () => {
  const { owned } = harness({ entry: SYNCED });
  const launch = await owned.resolveOwnedClosetVtoInput(closet('dress', 'denim skirt'));
  assert.equal(launch.ok, true);
  assert.equal(launch.garment.category, 'skirt');
  assert.deepEqual(
    eligibility.evaluateVtoEligibility({ ...launch.garment, featureEnabled: true, hasEntitlement: true }),
    { eligible: false, reason: 'unsupported_category' },
  );
});

test('CX-14 a garment that cannot be told apart is stopped with its own reason, not sent', async () => {
  const unclear = closet('dress', null, 'Summer favourite');
  const { owned } = harness({ entry: SYNCED });
  assert.equal(owned.canOfferOwnedClosetVto(unclear), true, 'the control stays, so the customer gets the explanation');
  assert.deepEqual(await owned.resolveOwnedClosetVtoInput(unclear), { ok: false, reason: 'unclear_garment' });
});

test('CX-14 shoes still offer nothing', () => {
  assert.equal(harness().owned.canOfferOwnedClosetVto(closet('shoes', 'dress shoes')), false);
});

const EDITED = '2026-12-26T11:00:00Z';
test('CX-14 a role edit that has not reached the server is not tried on in the old role', async () => {
  // Corrected on this phone from a top to a dress; the server still holds the top.
  const h = harness({ entry: SYNCED, response: row('top', null, 'Blue dress') });
  assert.deepEqual(await h.owned.resolveOwnedClosetVtoInput(closet('dress', null, 'Blue dress', null, EDITED)), { ok: false, reason: 'edit_not_saved' });
  assert.equal(h.queries(), 1);
});
test('an unsaved edit that leaves the role alone does not block try-on', async () => {
  const h = harness({ entry: SYNCED, response: row('dress', 'wrap dress', 'Old name') });
  assert.equal((await h.owned.resolveOwnedClosetVtoInput(closet('dress', 'wrap dress', 'New name', null, EDITED))).ok, true);
});
test('an unsaved edit keeps the K+ upgrade path when the server row is not readable', async () => {
  const h = harness({ entry: SYNCED });
  assert.equal((await h.owned.resolveOwnedClosetVtoInput(closet('dress', 'wrap dress', 'New name', null, EDITED))).ok, true);
});
test('an unsaved edit that cannot be checked is not tried on', async () => {
  const h = harness({ entry: SYNCED, response: { data: null, error: { message: 'offline' } } });
  assert.deepEqual(await h.owned.resolveOwnedClosetVtoInput(closet('dress', 'wrap dress', 'New name', null, EDITED)), { ok: false, reason: 'unavailable' });
});
test('a saved item is not looked up again', async () => {
  const h = harness({ entry: SYNCED });
  assert.equal((await h.owned.resolveOwnedClosetVtoInput(closet('dress', 'wrap dress'))).ok, true);
  assert.equal(h.queries(), 0);
});
