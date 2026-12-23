'use strict';

/** B42-REF-03 CX-07: continuing from a composed outfit to the existing try-on. */

const test = require('node:test');
const assert = require('node:assert/strict');
const { readSource, runModule } = require('./helpers/componentRenderer');

const eligibility = runModule('services/vto/vtoEligibility.ts', {});
const owned = runModule('services/vto/vtoOwnedGarment.ts', {
  './vtoEligibility': eligibility, '../actorScope': {}, '../supabaseClient': {},
  '../closet/closetSyncStore': {},
});
const { canTryOnOutfitPiece } = runModule('services/outfitPieceTryOn.ts', {
  './vto/vtoOwnedGarment': owned, './vto/vtoEligibility': eligibility,
});
const piece = (slot, category, subtype = null) => ({
  slot, closetItemId: 'c1', item: { id: 'c1', title: subtype ?? category, category, clothingType: null, subtype },
});

test('a piece offers try-on when it would be worn in the role it has in the outfit', () => {
  assert.equal(canTryOnOutfitPiece(piece('top', 'top', 'hoodie')), true);
  assert.equal(canTryOnOutfitPiece(piece('outerwear', 'jacket', 'denim jacket')), true);
  assert.equal(canTryOnOutfitPiece(piece('dress', 'dress', 'shirt dress')), true);
  assert.equal(canTryOnOutfitPiece(piece('bottom', 'pants', 'jeans')), true);
});

test('a skirt filed under the broad group "dress" is never tried on as a full dress', () => {
  assert.equal(canTryOnOutfitPiece(piece('bottom', 'dress', 'denim skirt')), false);
});

test('shoes, and a piece that left the Closet, offer nothing', () => {
  assert.equal(canTryOnOutfitPiece(piece('footwear', 'shoes', 'sneakers')), false);
  assert.equal(canTryOnOutfitPiece({ slot: 'top', closetItemId: 'c1', item: null }), false);
});

test('it opens the existing owned-item try-on with that piece', () => {
  const source = readSource('app/stylist/dressing-room/index.tsx');
  assert.match(source, /VTO_UI_ENABLED && entry\.item && canTryOnOutfitPiece\(entry\)/);
  assert.match(source, /router\.push\(\{ pathname: '\/closet\/try-on', params: \{ closetItemId: entry\.closetItemId \} \}\)/);
  assert.match(source, /accessibilityLabel=\{`Try on \$\{entry\.item\.title\}`\}/);
});
