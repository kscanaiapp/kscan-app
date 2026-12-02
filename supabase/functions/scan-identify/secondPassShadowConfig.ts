/**
 * Scanner selective second pass — SHADOW control (Build 42, Visual Intelligence 2.0).
 *
 * disabled → no evaluation, no log line. Byte-identical to the pre-change handler.
 * enabled  → every image-mode identification is evaluated for second-pass
 *            eligibility and ONE counts/closed-codes log line is written.
 *            No model call, no provider call, no response change, no storage.
 *
 * There is deliberately no "execute" mode. A real second inference pass may
 * only be added after this shadow measurement (trigger frequency) and a
 * benchmark A/B show it clears the Build 42 acceptance gates.
 *
 * Rollback without redeploy: unset SCANNER_SECOND_PASS_SHADOW_V1_ENABLED (default OFF).
 */

export const SECOND_PASS_SHADOW_DEFAULT_ENABLED = false;

export function isSecondPassShadowEnabled(
  envGet: (key: string) => string | undefined = (key) => {
    try {
      return Deno.env.get(key);
    } catch {
      return undefined;
    }
  },
): boolean {
  const raw = envGet('SCANNER_SECOND_PASS_SHADOW_V1_ENABLED')?.trim().toLowerCase();
  if (raw === 'false' || raw === '0' || raw === 'off' || raw === 'no') return false;
  if (raw === 'true' || raw === '1' || raw === 'on' || raw === 'yes') return true;
  return SECOND_PASS_SHADOW_DEFAULT_ENABLED;
}
