// B42-REF-02: the garment a name ends with decides its role.
//
// "dress shoes" are shoes, "oxford shirt" is a top and "bootcut jeans" are
// bottoms. One table of expected roles, written from garment meaning, checks the
// app and the Edge Function copy; a second one checks the try-on category.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function loadTsModule(relativePath, requireMap = {}) {
  const filename = path.join(ROOT, relativePath);
  const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  const sandbox = {
    __DEV__: false,
    console,
    URL,
    exports: mod.exports,
    module: mod,
    require: (specifier) => {
      if (specifier in requireMap) return requireMap[specifier];
      throw new Error(`Unexpected import in ${relativePath}: ${specifier}`);
    },
  };
  vm.createContext(sandbox);
  new vm.Script(output, { filename }).runInContext(sandbox);
  return mod.exports;
}

const roleCopies = {
  app: loadTsModule('types/fashionReasoning.ts').inferGarmentRole,
  'edge function': loadTsModule('supabase/functions/style-outfit-generate/reasoningContract.ts').inferGarmentRole,
};
const vtoCopies = {
  // The app copy (services/vto) is changed and tested with the mobile classification mirror.
  'edge function': loadTsModule('supabase/functions/vto-generate/vtoEligibility.ts', {
    '../_shared/scanHelpers.ts': loadTsModule('supabase/functions/_shared/scanHelpers.ts'),
  }).toCanonicalVtoCategory,
};

const NAMES_BY_ROLE = {
  shoes: [
    'sneakers', 'low-top sneakers', 'high-top sneakers', 'white low tops', 'high-tops', 'dress shoes', 'oxford shoes', 'oxfords',
    'black leather loafers', 'ankle boots', 'chelsea boots', 'booties', 'strappy sandals', 'ballet flats', 'slingback pumps',
    'boat shoes', 'heeled mules', 'espadrilles', 'slippers', 'brogues', 'stilettos', 'Footwear',
  ],
  bottom: [
    'denim skirt', 'pleated midi skirt', 'bootcut jeans', 'baggy jeans', 'flat-front trousers', 'dress pants', 'high-waisted shorts',
    'cargo pants', 'leggings', 'sweatpants', 'capris', 'Bottoms',
  ],
  top: [
    'oxford shirt', 'dress shirt', 'short-sleeve shirt', 'button-down', 'crewneck t-shirt', 'pullover hoodie', 'shoulder-tie blouse',
    'capri-blue tank top', 'turtleneck', 'bodysuit', 'crop top', 'sweatshirt', 'polo', 'tunic', 'henley', 'corset', 'quarter-zip', 'Tops', 'Tops & T-Shirts',
  ],
  outerwear: [
    'denim jacket', 'leather biker jacket', 'belted trench coat', 'blazer', 'puffer vest', 'cardigan', 'shirt jacket', 'hooded parka',
    'overcoat', 'dress coat', 'anorak', 'windbreaker', 'quilted bomber',
    'shacket', 'poncho', 'cape', 'waistcoat', 'Outerwear',
  ],
  dress: ['shirt dress', 'blazer dress', 'sweater dress', 'slip dress', 'strapless a-line gown', 't-shirt dress', 'sundress', 'Dresses'],
  jumpsuit: ['jumpsuit', 'denim overalls', 'romper'],
  bag: ['crossbody bag', 'crossbody', 'boston bag', 'belt bag', 'bucket bag', 'clutch', 'satchel', 'top handle bag', 'laptop bag', 'tote', 'handbags'],
  accessory: [
    'leather belt', 'silk scarf', 'aviator sunglasses', 'baseball cap', 'watch cap', 'hoop earrings', 'signet ring', 'bow tie',
    'pendant necklace', 'leather watches', 'reading glasses', 'wool beret', 'card wallet',
    'eyewear', 'boot socks', 'Accessories', 'Jewelry',
  ],
  other: ['something we have never seen', 'string', 'herringbone', 'tie-dye', 'landscape print', ''],
};

for (const [copy, inferGarmentRole] of Object.entries(roleCopies)) {
  test(`${copy}: a garment name maps to the garment it names`, () => {
    const wrong = [];
    for (const [role, names] of Object.entries(NAMES_BY_ROLE)) {
      for (const name of names) {
        const actual = inferGarmentRole(name);
        if (actual !== role) wrong.push(`${name}: ${actual}, expected ${role}`);
      }
    }
    assert.deepEqual(wrong, []);
  });

  test(`${copy}: the more specific label decides, the broad one is the fallback`, () => {
    assert.equal(inferGarmentRole('Dress', 'denim skirt'), 'bottom');
    assert.equal(inferGarmentRole('Tops', 'cardigan'), 'outerwear');
    assert.equal(inferGarmentRole('Shoes', 'black leather'), 'shoes');
    assert.equal(inferGarmentRole('Footwear', 'low-top'), 'shoes');
    assert.equal(inferGarmentRole(null, 'oxford shirt'), 'top');
    assert.equal(inferGarmentRole('jacket', null), 'outerwear');
  });

  test(`${copy}: details after the garment do not change it`, () => {
    assert.equal(inferGarmentRole('silk blouse with tie neck'), 'top');
    assert.equal(inferGarmentRole('trousers with belt'), 'bottom');
    assert.equal(inferGarmentRole('dress in shirt fabric'), 'dress');
  });
}

for (const [copy, toCanonicalVtoCategory] of Object.entries(vtoCopies)) {
  test(`${copy}: try-on places the garment that was named`, () => {
    const expected = {
      'dress shirt': 'top', 'oxford shirt': 'top', 'dress pants': 'pants', 'bootcut jeans': 'pants', 'denim skirt': 'skirt',
      'shirt dress': 'dress', 'blazer dress': 'dress', 'high low dress': 'dress', 'high low top': 'top', 'crop top': 'top', 'leather jacket': 'outerwear',
      // Not a body garment: these must never be sent as a dress or a top.
      'dress shoes': 'footwear', 'low-top sneakers': 'footwear', 'high-tops': 'footwear', oxfords: 'footwear', 'heeled mules': 'footwear',
      'top handle bag': 'bag',
    };
    for (const [name, category] of Object.entries(expected)) assert.equal(toCanonicalVtoCategory(name), category, name);
  });
}
