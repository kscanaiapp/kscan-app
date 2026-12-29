import { assert, assertEquals, assertStrictEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { withThinkingLevel } from './geminiThinking.ts';
import { MODEL_FLASH, MODEL_FLASH_LITE } from './llmModelRouting.ts';

const body = { contents: [], generationConfig: { temperature: 0, maxOutputTokens: 10 } };

Deno.test('unset, empty or unknown levels return the same body object', () => {
  for (const level of [undefined, null, '', '  ', 'off', 'xhigh', 'true', '0']) {
    assertStrictEquals(withThinkingLevel(body, MODEL_FLASH, level), body);
  }
});
Deno.test('a supported level is added for the primary model and keeps the other settings', () => {
  const before = JSON.stringify(body);
  const out = withThinkingLevel(body, MODEL_FLASH, ' LOW ');
  assertEquals(out.generationConfig, {
    temperature: 0, maxOutputTokens: 10, thinkingConfig: { thinkingLevel: 'low' },
  } as unknown as typeof body.generationConfig);
  assertEquals(JSON.stringify(body), before, 'the shared body is not mutated');
});
Deno.test('the Lite fallback never receives a level', () => {
  assertStrictEquals(withThinkingLevel(body, MODEL_FLASH_LITE, 'low'), body);
});
Deno.test('both customer surfaces resolve the level per attempted model, not once per request', () => {
  const read = (p: string) => Deno.readTextFileSync(new URL(p, import.meta.url));
  assert(read('../scan-identify/index.ts').includes("withThinkingLevel(geminiBody, attemptModel, Deno.env.get('SCAN_GEMINI_THINKING_LEVEL'))"));
  assert(read('../stylechat-generate/index.ts').includes("withThinkingLevel(geminiBody, modelName, readTrimmedEnv('STYLECHAT_GEMINI_THINKING_LEVEL'))"));
});
