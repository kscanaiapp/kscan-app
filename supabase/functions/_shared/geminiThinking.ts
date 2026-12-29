/**
 * Optional thinking-depth control for the primary Flash model.
 *
 * gemini-3.6-flash thinks at its provider default (medium) when a request does not
 * say otherwise, which adds latency and spends output tokens before the visible
 * answer. The Lite fallback already defaults to minimal, so it is never touched:
 * sending it a level could only make it slower.
 *
 * DEFAULT OFF. An unset, empty or unrecognised level returns the very same body
 * object, so the request bytes are unchanged.
 */
import { MODEL_FLASH } from './llmModelRouting.ts';

const LEVELS: ReadonlySet<string> = new Set(['minimal', 'low', 'medium', 'high']);

export function withThinkingLevel<T extends { generationConfig?: Record<string, unknown> | object }>(
  body: T,
  model: string,
  rawLevel: string | undefined | null,
): T {
  const level = typeof rawLevel === 'string' ? rawLevel.trim().toLowerCase() : '';
  if (model !== MODEL_FLASH || !LEVELS.has(level)) return body;
  return {
    ...body,
    generationConfig: { ...(body.generationConfig ?? {}), thinkingConfig: { thinkingLevel: level } },
  };
}
