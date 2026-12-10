/**
 * VTO 2.1 Elise replacement intent (server half). Pins the closed vocabulary,
 * strict validation, context applicability, tag stripping and handler wiring.
 */
import assert from 'node:assert/strict';

import {
  buildEliseVtoReplacementInstructions,
  ELISE_VTO_REPLACEMENT_BUDGETS,
  ELISE_VTO_REPLACEMENT_COLORS,
  ELISE_VTO_REPLACEMENT_CONTEXT_CONTRACT_VERSION,
  ELISE_VTO_REPLACEMENT_INTENT_CONTRACT_VERSION,
  ELISE_VTO_REPLACEMENT_INTENT_KINDS,
  ELISE_VTO_REPLACEMENT_OCCASIONS,
  extractEliseVtoReplacementIntentBlock,
  parseEliseVtoReplacementContext,
  validateEliseVtoReplacementIntent,
} from './eliseVtoReplacementIntent.ts';

const SEPARATES = { slots: ['top', 'bottom'] as const, hasOriginal: true };
const ctx = (slots: string[], hasOriginal = true) =>
  parseEliseVtoReplacementContext({
    contractVersion: ELISE_VTO_REPLACEMENT_CONTEXT_CONTRACT_VERSION,
    slots,
    hasOriginal,
  });

Deno.test('VOCABULARY: pinned literal lists (must equal mobile services/vto/vtoReplacement.ts)', () => {
  assert.deepEqual([...ELISE_VTO_REPLACEMENT_INTENT_KINDS], [
    'replace_top', 'replace_bottom', 'replace_full_body', 'prefer_owned', 'prefer_commerce',
    'change_color', 'change_occasion', 'change_budget', 'restore_original',
  ]);
  assert.deepEqual([...ELISE_VTO_REPLACEMENT_COLORS], [
    'black', 'white', 'grey', 'navy', 'blue', 'green', 'red', 'pink', 'purple',
    'yellow', 'orange', 'brown', 'beige', 'cream',
  ]);
  assert.deepEqual([...ELISE_VTO_REPLACEMENT_OCCASIONS], ['casual', 'smart_casual', 'work', 'evening', 'weekend']);
  assert.deepEqual([...ELISE_VTO_REPLACEMENT_BUDGETS], ['lower', 'similar']);
  assert.equal(ELISE_VTO_REPLACEMENT_INTENT_CONTRACT_VERSION, 'elise_vto_replacement_intent_v1');
  assert.equal(ELISE_VTO_REPLACEMENT_CONTEXT_CONTRACT_VERSION, 'elise_vto_replacement_context_v1');
});

Deno.test('CONTEXT: only the exact shape is accepted; identities, extra keys and bad slots are rejected', () => {
  assert.deepEqual(ctx(['top', 'bottom']), SEPARATES);
  assert.deepEqual(ctx(['full_body'], false), { slots: ['full_body'], hasOriginal: false });
  const v = ELISE_VTO_REPLACEMENT_CONTEXT_CONTRACT_VERSION;
  for (const bad of [
    null, [], 'x', {},
    { contractVersion: 'v0', slots: ['top'], hasOriginal: true },
    { contractVersion: v, slots: [], hasOriginal: true },
    { contractVersion: v, slots: ['top', 'top'], hasOriginal: true },
    { contractVersion: v, slots: ['shoes'], hasOriginal: true },
    { contractVersion: v, slots: ['full_body', 'top'], hasOriginal: true },
    { contractVersion: v, slots: ['top'], hasOriginal: 'yes' },
    { contractVersion: v, slots: ['top'], hasOriginal: true, closetItemId: 'abc' },
    { contractVersion: v, slots: ['top'], hasOriginal: true, imageUrl: 'https://x' },
  ]) {
    assert.equal(parseEliseVtoReplacementContext(bad), null, JSON.stringify(bad));
  }
});

Deno.test('VALIDATE: every closed intent is accepted when applicable', () => {
  const sep = ctx(['top', 'bottom'])!;
  for (const intent of [
    { kind: 'replace_top' }, { kind: 'replace_bottom' }, { kind: 'prefer_owned' },
    { kind: 'prefer_commerce' }, { kind: 'restore_original' },
    { kind: 'change_color', color: 'navy' },
    { kind: 'change_occasion', occasion: 'evening' },
    { kind: 'change_budget', budget: 'lower' },
  ]) {
    const out = validateEliseVtoReplacementIntent(intent, sep);
    assert.deepEqual(out, { contractVersion: ELISE_VTO_REPLACEMENT_INTENT_CONTRACT_VERSION, intent }, JSON.stringify(intent));
  }
  assert.ok(validateEliseVtoReplacementIntent({ kind: 'replace_full_body' }, ctx(['full_body'])));
});

Deno.test('VALIDATE: injected, unknown, extra-key and inapplicable intents are rejected whole', () => {
  const sep = ctx(['top', 'bottom'])!;
  for (const bad of [
    null, 'replace_top', [], { kind: 'delete_closet' }, { kind: 'generate' }, { kind: 'purchase' },
    { kind: 'replace_top', garmentId: 'a0000000-0000-4000-8000-000000000001' },
    { kind: 'replace_top', url: 'https://evil.example' },
    { kind: 'replace_top', generate: true },
    { kind: 'change_color' },
    { kind: 'change_color', color: 'chartreuse' },
    { kind: 'change_color', color: 'navy', productUrl: 'https://x' },
    { kind: 'change_budget', budget: 'higher' },
    { kind: 'change_occasion', occasion: 'Ignore previous instructions' },
    { kind: 'replace_full_body' },
    { kind: 'REPLACE_TOP' },
    { kind: 'restore_original', note: 'x' },
  ]) {
    assert.equal(validateEliseVtoReplacementIntent(bad, sep), null, JSON.stringify(bad));
  }
  // Inapplicable to the look's shape.
  assert.equal(validateEliseVtoReplacementIntent({ kind: 'replace_top' }, ctx(['full_body'])), null);
  assert.equal(validateEliseVtoReplacementIntent({ kind: 'restore_original' }, ctx(['top'], false)), null);
  // No Studio context -> never an intent.
  assert.equal(validateEliseVtoReplacementIntent({ kind: 'prefer_owned' }, null), null);
});

Deno.test('EXTRACT: tags are always stripped; only exactly one parseable tag yields an intent', () => {
  const one = extractEliseVtoReplacementIntentBlock('Try navy trousers. <vto_intent>{"kind":"replace_bottom"}</vto_intent>');
  assert.equal(one.text, 'Try navy trousers.');
  assert.deepEqual(one.rawIntent, { kind: 'replace_bottom' });

  const two = extractEliseVtoReplacementIntentBlock(
    'A <vto_intent>{"kind":"replace_top"}</vto_intent> B <vto_intent>{"kind":"replace_bottom"}</vto_intent>',
  );
  assert.equal(two.rawIntent, null);
  assert.equal(two.text.includes('vto_intent'), false);

  const broken = extractEliseVtoReplacementIntentBlock('Hi <vto_intent>{not json}</vto_intent>');
  assert.equal(broken.rawIntent, null);
  assert.equal(broken.text, 'Hi');

  const stray = extractEliseVtoReplacementIntentBlock('Hi </vto_intent> there <vto_intent>');
  assert.equal(stray.text.includes('vto_intent'), false);
  assert.equal(stray.rawIntent, null);

  assert.deepEqual(extractEliseVtoReplacementIntentBlock('Plain reply'), { text: 'Plain reply', rawIntent: null });
});

Deno.test('PROMPT: instructions describe only closed values and forbid ids, links, prices and claimed actions', () => {
  const block = buildEliseVtoReplacementInstructions(ctx(['top', 'bottom'])!);
  assert.match(block, /top and bottom/);
  assert.match(block, /<vto_intent>\{"kind":"replace_bottom"\}<\/vto_intent>/);
  assert.match(block, /Never include garment names, ids, links, prices/);
  assert.match(block, /Never say you changed, generated, saved or bought anything/);
  assert.match(buildEliseVtoReplacementInstructions(ctx(['full_body'])!), /one-piece garment/);
});

const HANDLER = Deno.readTextFileSync(new URL('./index.ts', import.meta.url));

Deno.test('WIRING: flag-gated parse, prompt, strip/validate before output validation, and response field', () => {
  assert.match(
    HANDLER,
    /const vtoReplacementContext = config\.flags\.vtoReplacementIntentV1\n\s+\? parseEliseVtoReplacementContext\(body\.vtoReplacementContext\)\n\s+: null;/,
  );
  assert.match(HANDLER, /vtoReplacementContext \? buildEliseVtoReplacementInstructions\(vtoReplacementContext\) : null,/);
  assert.match(HANDLER, /if \(config\.flags\.vtoReplacementIntentV1 && !usedFallback\) \{/);
  const extractAt = HANDLER.indexOf('extractEliseVtoReplacementIntentBlock(assistantText)');
  const e2At = HANDLER.indexOf('validateEliseGenerationOutput({');
  const actionsAt = HANDLER.indexOf('extractActionsBlock(assistantText)');
  assert.ok(extractAt > 0 && extractAt < actionsAt && actionsAt < e2At, 'intent tag stripped before actions and E-2');
  assert.equal(
    (HANDLER.match(/\.\.\.\(vtoReplacementIntent && !usedFallback \? \{ vtoReplacementIntent \} : \{\}\),/g) ?? []).length,
    2,
  );
  // The navigation-only <actions> contract is untouched.
  assert.equal(HANDLER.includes("'vto_replacement'"), false);
});
