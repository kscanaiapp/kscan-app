/**
 * B42-REF-02: a describing word must not decide the garment category.
 * "low-top sneakers" are footwear, "dress shoes" are not a dress.
 */
import assert from 'node:assert/strict';
import { normalizeCategory } from './scanHelpers.ts';
import { resolveScannerCategoryRoute } from '../scan-identify/scannerCategoryRoute.ts';
import { toCanonicalVtoCategory } from '../vto-generate/vtoEligibility.ts';

const expectAll = (fn: (s: string) => string, cases: Record<string, string>) => {
  for (const [input, expected] of Object.entries(cases)) assert.equal(fn(input), expected, input);
};

Deno.test('a describing word does not decide the category', () => {
  expectAll(normalizeCategory, {
    'low-top sneakers': 'footwear', 'high-top sneakers': 'footwear', 'mid top trainers': 'footwear',
    'white low tops': 'footwear', 'high-tops': 'footwear',
    'dress shoes': 'footwear', 'dress boots': 'footwear', 'dress shirt': 'top', 'dress pants': 'pants', 'dress trousers': 'pants',
    'oxfords': 'footwear', 'heeled mules': 'footwear', 'espadrilles': 'footwear',
    'top handle bag': 'bag', 'top-handle satchel': 'bag', 'blazer dress': 'dress', 'coat dress': 'dress',
  });
});

Deno.test('names that were already right stay right', () => {
  expectAll(normalizeCategory, {
    'sneakers': 'footwear', 'ankle boots': 'footwear', 'bootcut jeans': 'pants', 'flat-front trousers': 'pants',
    'crop top': 'top', 'tank top': 'top', 'high low top': 'top', 'oxford shirt': 'top', 'short-sleeve shirt': 'top',
    'shirt dress': 'dress', 'sweater dress': 'dress', 'high-low dress': 'dress', 'floral dress belt included': 'dress',
    'leather jacket': 'outerwear', 'dress coat': 'outerwear', 'blazer': 'blazer', 'belt bag': 'bag', 'leather belt': 'accessory',
    // Unknown labels stay as they are: callers rely on it (skirts are handled by each feature).
    'denim skirt': 'denim skirt', 'jumpsuit': 'jumpsuit',
  });
});

Deno.test('the scan route follows the garment', () => {
  expectAll((knownSubtype) => resolveScannerCategoryRoute({ requestMode: 'legacy_single_item', knownCategory: null, knownSubtype }), {
    'low-top sneakers': 'footwear', 'high-top sneakers': 'footwear', 'dress shoes': 'footwear', 'oxfords': 'footwear', 'heeled mules': 'footwear',
    'belt bag': 'bags', 'top handle bag': 'bags', 'satchel': 'bags',
    'denim skirt': 'apparel', 'dress shirt': 'apparel', 'bootcut jeans': 'apparel', 'jumpsuit': 'apparel', 'leather jacket': 'apparel',
    'aviator sunglasses': 'accessories', 'leather belt': 'accessories', 'watch cap': 'accessories',
  });
  // The recorded sneaker answer: a supported category must not be overruled by "top".
  assert.equal(resolveScannerCategoryRoute({ requestMode: 'legacy_single_item', knownCategory: 'footwear', knownSubtype: 'low-top sneakers' }), 'footwear');
});

Deno.test('try-on reads the same garment', () => {
  expectAll(toCanonicalVtoCategory, {
    'dress shirt': 'top', 'dress pants': 'pants', 'low-top sneakers': 'footwear', 'denim skirt': 'skirt', 'shirt dress': 'dress',
  });
});
