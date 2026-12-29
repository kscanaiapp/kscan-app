/**
 * B42-REF-02: wording of the scan title and of the shopping query.
 * Every identification below is a recorded provider answer from the evaluation.
 */
import assert from 'node:assert/strict';
import { buildQualityResultLabel } from './scannerQualityGate.ts';
import { buildCategoryCommerceQueries } from './commerceRelevanceQueries.ts';
import { resolveMaterialCertainty } from './commerceRelevanceColorMaterial.ts';
import { synonymVariantQuery } from './vri03ScanImprovements.ts';

const id = (silhouette: string, primary_color: string, material_estimate: string, subtype: string, item_type = '') => ({
  silhouette, primary_color, material_estimate, subtype, item_type,
});

Deno.test('a scan title says each word once and keeps the colour', () => {
  const cases: [ReturnType<typeof id>, string][] = [
    [id('straight', 'black', 'distressed leather', 'leather jacket'), 'Straight Black Distressed Leather Jacket'],
    [id('relaxed pullover', 'white', 'cotton blend knit', 'pullover hoodie'), 'Relaxed White Cotton Blend Knit Pullover Hoodie'],
    [id('aviator', 'brown', 'metal frame', 'aviator sunglasses'), 'Brown Metal Frame Aviator Sunglasses'],
    [id('satchel', 'blue', 'canvas with leather-look trim', 'satchel'), 'Blue Canvas Satchel'],
    [id('low-top', 'white', 'canvas upper, rubber sole', 'low-top sneakers'), 'White Canvas Low-Top Sneakers'],
    [id('low-profile sneaker', 'red', 'synthetic mesh upper, rubber outsole', 'low-top sneakers'), 'Low-Profile Red Synthetic Mesh Low-Top Sneakers'],
    [id('low-top running shoe', 'red', 'synthetic knit mesh', 'low-top sneakers'), 'Running Red Synthetic Knit Mesh Low-Top Sneakers'],
    [id('fitted jacket', 'black', 'distressed leather-look', 'leather jacket'), 'Fitted Black Distressed Leather-Look Jacket'],
    [id('structured satchel', 'blue', 'canvas and synthetic leather', 'satchel'), 'Structured Blue Canvas And Synthetic Leather Satchel'],
  ];
  for (const [input, expected] of cases) assert.equal(buildQualityResultLabel(input, 'high'), expected);
});

Deno.test('a title that was already clean does not change', () => {
  assert.equal(buildQualityResultLabel(id('straight-leg', 'blue', 'denim', 'jeans'), 'high'), 'Straight-Leg Blue Denim Jeans');
  assert.equal(buildQualityResultLabel(id('a-line', 'white', 'satin', 'gown'), 'high'), 'A-Line White Satin Gown');
  assert.equal(buildQualityResultLabel(id('', 'black', 'leather', 'boots', 'footwear'), 'low'), 'Black Footwear');
});

Deno.test('a synthetic or secondary material is never searched as real leather', () => {
  const search = (material: string) => resolveMaterialCertainty(material)?.searchMaterial;
  assert.equal(search('synthetic leather'), 'faux leather');
  assert.equal(search('PU leather'), 'faux leather');
  assert.equal(search('imitation leather'), 'faux leather');
  assert.equal(search('faux suede'), 'faux suede');
  assert.equal(search('suede'), 'suede');
  assert.equal(search('canvas and synthetic leather'), 'canvas');
  assert.equal(search('canvas with leather-look trim'), 'canvas');
  assert.equal(search('canvas with leather trim'), 'canvas');
  assert.equal(search('leather'), 'leather');
  assert.equal(search('leather and suede'), 'leather');
  assert.equal(search('faux leather'), 'faux leather');
  assert.equal(search('distressed leather'), 'leather');
});

Deno.test('a fabric description is searched by its fabric, not as a sentence', () => {
  assert.equal(resolveMaterialCertainty('satin-finish woven fabric')?.searchMaterial, 'satin');
  assert.equal(resolveMaterialCertainty('cotton blend knit')?.searchMaterial, 'cotton');
  assert.equal(resolveMaterialCertainty('canvas upper, rubber sole')?.searchMaterial, 'canvas');
  assert.equal(resolveMaterialCertainty('leather-look')?.certainty, 'appearance_only');
  assert.equal(resolveMaterialCertainty('synthetic mesh upper')?.certainty, 'unsupported');
});

const query = (identification: Record<string, unknown>, categoryRoute: 'accessories' | 'bags' | 'apparel') =>
  buildCategoryCommerceQueries({ identification, categoryRoute, detailLevel: 'specific', qualityBand: 'high' }).primary;

Deno.test('the shopping query has no leftover half of a split phrase', () => {
  assert.equal(query({ item_type: 'accessories', subtype: 'aviator sunglasses', primary_color: 'gold' }, 'accessories'), 'gold aviator sunglasses');
  assert.equal(query({ item_type: 'accessories', subtype: 'hoop earrings', primary_color: 'silver' }, 'accessories'), 'silver hoop earrings');
  assert.equal(query({ item_type: 'accessories', subtype: 'hoop earrings', primary_color: 'brown', finish: 'gold tone' }, 'accessories'), 'brown hoop earrings gold tone');
});

Deno.test('a mixed-material bag is searched by its main material', () => {
  assert.equal(
    query({ item_type: 'bag', subtype: 'satchel', primary_color: 'blue', silhouette: 'structured satchel', material_estimate: 'canvas and synthetic leather' }, 'bags'),
    'blue satchel structured canvas',
  );
});

Deno.test('a single sneaker has the same fallback wording as a pair', () => {
  assert.equal(synonymVariantQuery('red low-top sneaker'), 'red low-top trainer');
  assert.equal(synonymVariantQuery('red low-top sneakers'), 'red low-top trainers');
});
