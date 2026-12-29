/**
 * Build 34 Scanner audit — SCAN-006.
 *
 * `isWeakQuery` stops a commerce request before ANY provider call, and the
 * client renders that outcome as "No strong shopping match found." So every
 * query it rejects is a garment the user is told has no match, for a search
 * that never ran.
 *
 * The two-meaningful-word branch decided this with a seven-token allowlist
 * (polo / blazer / handbag / sneakers / coat / dress / trench). Every other
 * category — hoodie, jeans, t-shirt, bag, boots, skirt, scarf, sunglasses —
 * was rejected. Measured live on App Staging over the repo's own QA fixtures:
 * 6 of 13 detected garments (46%) returned `errorType: 'weak_query'` with
 * `providersTried: []`.
 *
 * The bar is widened to the project's own taxonomy (`normalizeCategory`),
 * not to "anything goes": an all-generic query is still weak, and a query
 * that names no garment at all is still weak.
 */
import assert from 'node:assert/strict';
import { getFastCommerceResults, isWeakQuery } from './scanCommerceRouter.ts';

/** Real two-term queries the detection path produces for a detected garment. */
const RETRIEVABLE_TWO_TERM = [
  'white hoodie',
  'blue jeans',
  'white t-shirt',
  'blue crossbody bag',
  'black boots',
  'denim skirt',
  'gold sunglasses',
  'red scarf',
  'black beanie',
  'brown loafers',
  'navy cardigan',
  'grey sweatpants',
  'black tote',
  'white sneakers',
  'camel coat',
  // Common names the shared category does not know: these ran no search at all.
  'grey sweatshirt',
  'black eyeglasses',
  'white henley',
  'blue tunic',
  'black fedora',
  'brown slippers',
  'red sari',
  'silver wristwatch',
];

for (const query of RETRIEVABLE_TWO_TERM) {
  Deno.test(`"${query}" is a retrievable commerce query, not a weak one`, () => {
    assert.equal(
      isWeakQuery(query),
      false,
      `"${query}" names a garment and a colour — rejecting it means the user is told ` +
        '"No strong shopping match found." for a search that never ran',
    );
  });
}

/** Regressions: the gate must still reject what it was built to reject. */
const STILL_WEAK = [
  ['', 'an empty query'],
  ['ab', 'a query under three characters'],
  ['thing', 'a single generic noun (pinned by commerceFunnel.v127.test.ts)'],
  ['stylish outfit', 'an all-generic phrase naming no garment'],
  ['cute nice lovely', 'pure adjectives'],
  ['beautiful gorgeous', 'pure adjectives'],
  ['black navy', 'two colours and no garment'],
  ['fashion item', 'placeholder nouns only'],
];

for (const [query, why] of STILL_WEAK) {
  Deno.test(`weak: ${why} ("${query}")`, () => {
    assert.equal(isWeakQuery(query), true, `${why} must still be rejected before any provider call`);
  });
}

Deno.test('three or more meaningful words were never gated and still are not', () => {
  for (const q of [
    'black turtleneck sweater',
    'red low-top sneakers',
    'blue denim mini skirt',
    'black leather jacket fitted',
  ]) {
    assert.equal(isWeakQuery(q), false, `"${q}" must reach a provider`);
  }
});

Deno.test('the seven-token allowlist cases keep working', () => {
  for (const q of ['navy blazer', 'white polo', 'black handbag', 'beige trench', 'white sneakers']) {
    assert.equal(isWeakQuery(q), false, `"${q}" was accepted before and must stay accepted`);
  }
});

Deno.test('a colour alone is still weak — widening the vocabulary is not removing the gate', () => {
  assert.equal(isWeakQuery('black'), true);
  assert.equal(isWeakQuery('white'), true);
});

/** What the customer's search becomes when the identified name is not on any list. */
async function searchedFor(identification: Record<string, unknown>, relevanceRoute = 'footwear') {
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => Promise.resolve(new Response('{}', { status: 200 }));
  try {
    const { errorType, query } = await getFastCommerceResults({
      mode: 'image', identification, relevanceEnabled: true, relevanceRoute, qualityBand: 'moderate',
      qualityDetailLevel: 'moderate',
    } as Parameters<typeof getFastCommerceResults>[0]);
    return { errorType, query };
  } finally {
    globalThis.fetch = realFetch;
  }
}

Deno.test('an identified garment with an unlisted name is searched with its category, never dropped', async () => {
  const r = await searchedFor({ item_type: 'footwear', subtype: 'huarache', primary_color: 'brown' });
  assert.notEqual(r.errorType, 'weak_query');
  assert.equal(r.query, 'brown huarache footwear');
});

Deno.test('a scan that names no garment is still not searched', async () => {
  const r = await searchedFor({ item_type: 'fashion item', subtype: 'unknown', primary_color: 'brown' }, 'apparel');
  assert.equal(r.errorType, 'weak_query');
});
