/**
 * Option C rollout controls (Phase G).
 *
 * Reuses the existing server-controlled configuration authority
 * (`public.app_config`, service-role read) instead of new environment secrets:
 * both Supabase projects are at the 100 user-secret cap, and app_config rows
 * are per-project, so Staging and Production stay isolated.
 *
 * Three INDEPENDENT stages, each default OFF:
 *   option_c_oc02_proposals      Elise may create an OC-02 proposal
 *   option_c_oc02_authorization  the customer confirmation API answers
 *   option_c_oc03_execution      OC-03 may execute an approved handoff
 *
 * Strictly fail closed. Unlike `readAppConfigFlag` (Boolean(value.enabled),
 * where the STRING "false" reads as ON), a stage is ON only when the row's
 * value is exactly `{ "enabled": true, "version": 1 }` (extra keys refused).
 * Missing row, invalid JSON shape, read error or timeout => OFF. Turning a row
 * off (or deleting it) is the immediate rollback; no redeploy is needed.
 * No row is created by this code.
 */
import { rest } from "../../deletion/common.ts";

export const OPTION_C_CONTROL_KEYS = Object.freeze(
  {
    proposals: "option_c_oc02_proposals",
    authorization: "option_c_oc02_authorization",
    execution: "option_c_oc03_execution",
  } as const,
);
export type OptionCStage = keyof typeof OPTION_C_CONTROL_KEYS;
export type OptionCControls = Readonly<Record<OptionCStage, boolean>>;
export const ALL_OFF: OptionCControls = Object.freeze({
  proposals: false,
  authorization: false,
  execution: false,
});

/** Returns the raw `value` json of each present key; absent keys are omitted. */
export type ControlRowReader = (
  keys: readonly string[],
) => Promise<Record<string, unknown>>;

export function stageEnabled(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const keys = Object.keys(v).sort();
  return keys.length === 2 && keys[0] === "enabled" && keys[1] === "version" &&
    v.enabled === true && v.version === 1;
}

export async function readOptionCControls(
  read: ControlRowReader,
): Promise<OptionCControls> {
  try {
    const rows = await read(Object.values(OPTION_C_CONTROL_KEYS));
    if (!rows || typeof rows !== "object") return ALL_OFF;
    return Object.freeze({
      proposals: stageEnabled(rows[OPTION_C_CONTROL_KEYS.proposals]),
      authorization: stageEnabled(rows[OPTION_C_CONTROL_KEYS.authorization]),
      execution: stageEnabled(rows[OPTION_C_CONTROL_KEYS.execution]),
    });
  } catch {
    return ALL_OFF;
  }
}

/** Default reader: one service-role app_config read, 1.5 s budget, fail closed. */
export const appConfigControlReader: ControlRowReader = async (keys) => {
  const list = keys.map((k) => `"${k.replace(/[^a-z0-9_]/g, "")}"`).join(",");
  const response = await rest(`app_config?select=key,value&key=in.(${list})`, {
    method: "GET",
    signal: AbortSignal.timeout(1_500),
  });
  if (!response.ok) throw new Error("controls_unavailable");
  const rows: unknown = await response.json();
  if (!Array.isArray(rows)) throw new Error("controls_malformed");
  const out: Record<string, unknown> = {};
  for (const row of rows) {
    if (
      row && typeof row === "object" &&
      typeof (row as { key?: unknown }).key === "string"
    ) {
      out[(row as { key: string }).key] = (row as { value?: unknown }).value;
    }
  }
  return out;
};
