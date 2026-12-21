/**
 * Scanner Contextual Intelligence V2 — index.ts wiring invariants.
 *
 * index.ts is a Deno.serve() entrypoint and cannot be imported, so (as in
 * commerceFunnel.v127.test.ts) its wiring is asserted on the source: where the
 * V2 hooks sit relative to auth, the durable quota, the image-payload
 * rejection and the single provider call, and that both hooks are behind the
 * default-OFF flag. Behaviour of the hooks themselves is covered in
 * contextualIntelligenceV2.test.ts.
 */
import assert from 'node:assert/strict';

const read = (file: string) => Deno.readTextFile(new URL(`./${file}`, import.meta.url));

const V2_MODULES = [
  'contextualIntelligenceV2Config.ts',
  'fashionAttributesV2.ts',
  'outfitContextV2.ts',
  'scanContextTokenV2.ts',
  'discoveryIntentV2.ts',
  'attributeRankingV2.ts',
  'contextualIntelligenceV2.ts',
];

function modeB(src: string): { block: string; start: number } {
  const start = src.indexOf('if (commerceFunnelEnabled && isCommerceOnlyRequest(body)) {');
  const end = src.indexOf('\n  if (useMultiItemProvider && requestMode ===', start);
  assert.ok(start > 0 && end > start, 'MODE B block not found');
  return { block: src.slice(start, end), start };
}

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

Deno.test('wiring: both V2 hooks are behind the default-OFF flag', async () => {
  const src = await read('index.ts');
  assert.equal(count(src, 'isScannerContextualIntelligenceV2Enabled()'), 2);
  assert.match(src, /if \(body\.refinement !== undefined && isScannerContextualIntelligenceV2Enabled\(\)\) \{\s+const resolution = await resolveScannerRefinementV2\(/);
  assert.match(src, /if \(isScannerContextualIntelligenceV2Enabled\(\)\) \{\s+finalResponse = await attachScannerContextualIntelligenceV2\(finalResponse, \{/);
  // Downstream V2 work is keyed on the resolved plan, which only exists when the flag was on.
  assert.equal(count(src, 'resolveScannerRefinementV2('), 1);
  assert.equal(count(src, 'attachScannerContextualIntelligenceV2('), 1);
  assert.equal(count(src, 'applyScannerRefinementRankingV2('), 1);
  assert.match(src, /if \(scannerRefinementV2\) \{\s+const refined = applyScannerRefinementRankingV2\(products, scannerRefinementV2\);/);
});

Deno.test('wiring: refinement is resolved after the whole MODE B spend boundary and before the provider', async () => {
  const { block } = modeB(await read('index.ts'));
  const at = (needle: string) => {
    const i = block.indexOf(needle);
    assert.ok(i >= 0, `missing: ${needle}`);
    return i;
  };
  const resolve = at('resolveScannerRefinementV2(');
  // B33-SEC-002 / P1-A order is preserved: nothing of the body is parsed
  // before auth, the burst guard, the durable quota and the image rejection.
  assert.ok(at('if (!auth.isAuthenticated || !userId || auth.authError) {') < resolve);
  assert.ok(at('if (auth.isAnonymous) {') < resolve);
  assert.ok(at('checkCommerceOnlyRateLimit(commerceOnlyFingerprint)') < resolve);
  assert.ok(at('await checkAuthenticatedScanQuota(') < resolve);
  assert.ok(at('rejectImagePayloadForCommerceOnly(body)') < resolve);
  assert.ok(resolve < at('const evidence = readCommerceOnlyEvidence(body);'));
  assert.ok(resolve < at('const fast = await getFastCommerceResults({'));
  // Refinement reuses the one existing provider call; it never adds another.
  assert.equal(count(block, 'getFastCommerceResults('), 1);
  assert.equal(count(block, 'enrichCommerceOffers('), 1);
  assert.equal(count(block, 'captureCommerceOutcomeNonBlocking({'), 2);
});

Deno.test('wiring: refinement only swaps client evidence for signed-context evidence', async () => {
  const { block } = modeB(await read('index.ts'));
  assert.match(
    block,
    /scannerRefinementV2 = resolution;\s+body = \{\s+\.\.\.body,\s+identification: resolution\.evidence\.identification,\s+attributes: undefined,\s+searchQueries: resolution\.evidence\.searchQueries,\s+\};\s+\}\s+const evidence = readCommerceOnlyEvidence\(body\);/,
  );
  // The swapped evidence still passes through the existing quality gate.
  assert.ok(block.indexOf('const evidence = readCommerceOnlyEvidence(body);') < block.indexOf('applyScannerQualityGate(evidence.identification'));
});

Deno.test('wiring: refinement ranking runs after annotations and before canonical grouping', async () => {
  const { block } = modeB(await read('index.ts'));
  const apply = block.indexOf('applyScannerRefinementRankingV2(');
  assert.ok(block.indexOf('attachWatchCapability(products)') < apply);
  assert.ok(block.indexOf('annotateMatchConfidence(products') < apply);
  assert.ok(apply < block.indexOf('const canonical = buildCanonicalCommerce(products);'));
  assert.match(block, /\.\.\.\(scannerRefinementBlockV2 \? \{ scannerRefinement: scannerRefinementBlockV2 \} : \{\}\),/);
  assert.match(block, /\.\.\.\(scannerRefinementV2 \? \{ scannerRefinement: describeScannerRefinementWithoutResultsV2\(scannerRefinementV2\) \} : \{\}\),/);
});

Deno.test('wiring: the image/text contract is attached last, before persistence and audit', async () => {
  const src = await read('index.ts');
  const attach = src.indexOf('finalResponse = await attachScannerContextualIntelligenceV2(');
  assert.ok(src.indexOf('if (isV2Request) {\n      const v2Validation') < attach);
  const tail = src.slice(attach);
  assert.ok(tail.indexOf('captureImageModeScanIntelligence({') > 0);
  assert.ok(tail.indexOf('buildAuditEvent(') > 0);
  const call = tail.slice(0, tail.indexOf('});') + 3);
  // Only metadata the request already produced; never the image.
  for (const forbidden of ['imageBase64', 'imageUrl', 'parentImage', 'body.image', 'req.']) {
    assert.equal(call.includes(forbidden), false, forbidden);
  }
  assert.match(call, /refinementRouteAvailable: commerceFunnelEnabled,/);
});

Deno.test('financial control: V2 modules make no network, model, database or provider call', async () => {
  for (const file of V2_MODULES) {
    const src = await read(file);
    for (const forbidden of [
      'fetch(',
      'createClient(',
      'generativelanguage',
      'GEMINI',
      'getFastCommerceResults',
      'enrichCommerceOffers',
      'searchShopping',
      '.from(',
      '.rpc(',
      'Deno.serve',
    ]) {
      assert.equal(src.includes(forbidden), false, `${file} contains ${forbidden}`);
    }
  }
});

Deno.test('configuration: V2 reads only its own flag and the existing service secret', async () => {
  for (const file of V2_MODULES) {
    const src = await read(file);
    const reads = [...src.matchAll(/Deno\.env\.get\(([^)]*)\)/g)].map((m) => m[1].trim());
    for (const r of reads) assert.ok(r === 'key', `${file} reads env ${r} directly`);
    const literals = [...src.matchAll(/'([A-Z][A-Z0-9_]{6,})'/g)].map((m) => m[1]);
    for (const name of literals) {
      assert.ok(
        name === 'SUPABASE_SERVICE_ROLE_KEY' || name === 'SCANNER_CONTEXTUAL_INTELLIGENCE_V2_ENABLED' ||
          name === 'NON_FASHION', // existing category sentinel from normalizeCategory, not configuration
        `${file} references env-like name ${name}`,
      );
    }
  }
  const token = await read('scanContextTokenV2.ts');
  assert.ok(token.includes("envGet('SUPABASE_SERVICE_ROLE_KEY')"));
});

Deno.test('privacy: V2 log lines carry counts and enums only', async () => {
  for (const file of V2_MODULES) {
    const src = await read(file);
    for (const m of src.matchAll(/console\.(?:log|warn|error|info)\(([\s\S]*?)\);\n/g)) {
      const args = m[1];
      const forbidden = /\b(userId|token|identification|title|productUrl|imageUrl|refinedQuery|text|customerText|brand|scanId)\b|JSON\.stringify/;
      // Inspect the logged VALUES (not the format string); brand.status is an enum.
      const values = args.replace(/^\s*'[^']*',?/, '').replace(/\.brand\.status\b/g, '.brandStatus');
      assert.equal(forbidden.test(values), false, `${file} logs ${values.slice(0, 160)}`);
    }
  }
});

Deno.test('scope: V2 adds no second taxonomy, provider abstraction or commerce broker', async () => {
  const attrs = await read('fashionAttributesV2.ts');
  assert.ok(attrs.includes("import { normalizeCategory } from '../_shared/scanHelpers.ts'"));
  assert.ok(attrs.includes('resolveScannerBrandEvidence'));
  assert.ok(attrs.includes('resolveColorCertainty'));
  const ranking = await read('attributeRankingV2.ts');
  for (const reused of ['annotateMatchConfidence', 'listingBrandVerdict', 'classifyDestination', 'normalizeCurrencyCode', 'normalizeCommerceCategoryText']) {
    assert.ok(ranking.includes(reused), reused);
  }
  // Ranking never reads merchant identity.
  for (const field of ['p.source', '.source)', "['source']"]) {
    const uses = ranking.split('\n').filter((l) => l.includes(field) && !l.trim().startsWith('//') && !l.trim().startsWith('*'));
    // The only permitted read is grouping offers of one product across merchants.
    for (const line of uses) assert.match(line, /sources = new Set/, line);
  }
});
