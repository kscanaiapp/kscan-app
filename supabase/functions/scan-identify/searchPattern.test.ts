/** The customer's search must carry the pattern: a floral dress was searched as "red wrap dress jersey". */
import assert from 'node:assert/strict';
import { buildCategoryCommerceQueries } from './commerceRelevanceQueries.ts';

const search = (categoryRoute: string, identification: Record<string, unknown>) =>
  buildCategoryCommerceQueries({
    identification, categoryRoute, qualityBand: 'high', detailLevel: 'specific', materialAllowed: true, brandAllowed: false,
  } as Parameters<typeof buildCategoryCommerceQueries>[0]).primary;

Deno.test('clothing and bags are searched with their pattern, right after the garment', () => {
  assert.equal(search('apparel', { item_type: 'dress', subtype: 'wrap dress', primary_color: 'red', pattern: 'floral', material_estimate: 'jersey' }), 'red wrap dress floral jersey');
  assert.equal(search('apparel', { item_type: 'blazer', subtype: 'double-breasted blazer', primary_color: 'navy', pattern: 'pinstripe', material_estimate: 'wool' }), 'navy double-breasted blazer pinstripe wool');
  assert.equal(search('bags', { item_type: 'bag', subtype: 'crossbody bag', primary_color: 'black', pattern: 'quilted', material_estimate: 'leather' }), 'black crossbody bag quilted leather');
});

Deno.test('a long pattern description adds only its pattern word', () => {
  assert.equal(search('apparel', { item_type: 'top', subtype: 'blouse', primary_color: 'white', pattern: 'small scattered floral motif on a pale ground' }), 'white blouse floral');
});

Deno.test('two-word patterns stay whole, and a trim is not the pattern', () => {
  assert.equal(search('apparel', { item_type: 'dress', subtype: 'sundress', primary_color: 'black', pattern: 'polka dot' }), 'black sundress polka dot');
  assert.equal(search('apparel', { item_type: 'dress', subtype: 'sundress', primary_color: 'black', pattern: 'solid with striped trim' }), 'black sundress');
});

Deno.test('a pattern already in the garment name, or a logo, is not added', () => {
  assert.equal(search('apparel', { item_type: 'outerwear', subtype: 'plaid coat', primary_color: 'beige', pattern: 'tartan' }), 'beige plaid coat');
  assert.equal(search('apparel', { item_type: 'top', subtype: 'cycling jersey', primary_color: 'yellow', pattern: 'logo print' }), 'yellow cycling jersey');
});

Deno.test('a plain garment gains nothing, and shoe stripes stay out of the search', () => {
  assert.equal(search('apparel', { item_type: 'dress', subtype: 'slip dress', primary_color: 'black', pattern: 'solid' }), 'black slip dress');
  assert.ok(!/strip/.test(search('footwear', { item_type: 'footwear', subtype: 'low-top sneakers', primary_color: 'white', pattern: 'striped' })));
});
