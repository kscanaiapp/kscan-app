// Orphan-media sweep activation-safety primitives (Maintenance Cycle 01, MC01-SEC-01).
//
// The sweep used to choose its destructive mode with
//
//     dryRun = envDryRun || dryRunFlag || !enabled
//
// where both flags came from a local reader that returned
// `Boolean(rows[0].value.enabled)` and collapsed "row absent", "value
// malformed" and "lookup failed" into `false`. That collapse is safe for the
// kill switch (`orphan_media_sweep_enabled`) but BACKWARDS for the inverted
// safety flag (`orphan_media_sweep_dry_run`): with the sweep enabled, a
// dry-run row that could not be positively read resolved to LIVE and the run
// removed storage objects. A malformed `{"enabled": 0}` or `{"enabled": ""}`
// did the same, and a malformed `{"enabled": "false"}` kill switch read as ON.
//
// This is the same defect the account-deletion worker repaired in
// `_shared/deletion/workerMode.ts`; the rule here mirrors it exactly. It lives
// in this function's own directory so that only this one governed bundle
// changes.

export type SweepFlagState =
  | 'explicit_true'
  | 'explicit_false'
  | 'missing'
  | 'malformed'
  | 'read_error';

/**
 * Classifies one governed `app_config` flag lookup WITHOUT collapsing
 * uncertainty. The governed row shape is `{"enabled": true | false}` and
 * `enabled` must be a real boolean; a truthy or falsy non-boolean is
 * `malformed`, never silently coerced.
 */
export async function readSweepFlagState(
  lookup: () => Promise<Response>,
): Promise<SweepFlagState> {
  let response: Response;
  try {
    response = await lookup();
  } catch {
    return 'read_error';
  }
  if (!response.ok) return 'read_error';

  let rows: unknown;
  try {
    rows = await response.json();
  } catch {
    return 'malformed';
  }

  if (!Array.isArray(rows)) return 'malformed';
  if (rows.length === 0) return 'missing';

  const value = (rows[0] as { value?: unknown } | null)?.value;
  if (value === null || value === undefined) return 'missing';
  if (typeof value !== 'object' || Array.isArray(value)) return 'malformed';

  const enabled = (value as { enabled?: unknown }).enabled;
  if (enabled === true) return 'explicit_true';
  if (enabled === false) return 'explicit_false';
  return 'malformed';
}

/**
 * The sweep's destructive-mode decision.
 *
 * INVARIANT: any uncertainty resolves to dry run. Live removal requires a
 * positively read, explicitly true kill switch AND a positively read,
 * explicitly false dry-run flag AND no environment override. The environment
 * override can only force safety.
 */
export function resolveOrphanSweepDryRun(input: {
  enabled: SweepFlagState;
  dryRun: SweepFlagState;
  envDryRun: boolean;
}): boolean {
  if (input.envDryRun) return true;
  if (input.enabled !== 'explicit_true') return true;
  if (input.dryRun !== 'explicit_false') return true;
  return false;
}
