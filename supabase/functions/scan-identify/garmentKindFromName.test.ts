/**
 * The last garment word names the item: a "short-sleeve shirt" is a shirt and
 * "dress shoes" are shoes. Words before it only describe it.
 */
import { strict as assert } from 'node:assert';
import { applyQualityTaxonomyTune } from './qualityTuneNormalize.ts';

const tune = (item_type: string, subtype: string) => {
  const { identification } = applyQualityTaxonomyTune({ item_type, subtype, primary_color: 'black' });
  return [identification.item_type, String(identification.subtype).toLowerCase()];
};

const CORRECT_PAIRS: Record<string, string[]> = {
  top: ['short-sleeve shirt', 'short sleeve polo shirt', 'dress shirt', 'cap-sleeve top', 'flat-knit sweater', 'trench-style top', 'sweater vest'],
  outerwear: ['short jacket', 'shirt jacket', 'sweater coat', 'dress coat', 'puffer vest'],
  blazer: ['tuxedo jacket', 'suit jacket', 'double-breasted blazer'],
  dress: ['blazer dress', 'trench dress', 'shirt dress', 'wide-leg jumpsuit', 'short jumpsuit'],
  pants: ['dress pants', 'flat-front trousers', 'boot-cut jeans', 'denim shorts'],
  footwear: ['dress shoes', 'short boots', 'cap-toe oxfords', 'low-top sneakers', 'sneaker low-top'],
  bag: ['wallet', 'belt bag', 'flat clutch', 'top handle bag'],
  accessory: ['wallet', 'flat cap', 'tank watch', 'dress belt', 'short necklace'],
};

for (const [category, names] of Object.entries({ ...CORRECT_PAIRS, eyewear: ['rectangular sunglasses'], accessories: ['beaded bracelet'] })) {
  Deno.test(`a correct ${category} answer is left alone`, () => {
    for (const name of names) assert.deepEqual(tune(category, name), [category, name]);
  });
}

Deno.test('a wrong category is still corrected from the garment name', () => {
  assert.equal(tune('dress', 'wide-leg trousers')[0], 'pants');
  assert.equal(tune('blazer', 'trench coat')[0], 'outerwear');
  assert.equal(tune('outerwear', 'blazer')[0], 'blazer');
  assert.equal(tune('top', 'black dress with leather belt')[0], 'dress');
  assert.equal(tune('top', 'shirt dress')[0], 'dress');
});
