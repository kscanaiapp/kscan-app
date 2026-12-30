/**
 * Entrypoint only: binds the reconciliation handler to the service-role
 * database authorities and the provider the server is configured to use.
 * The authority chain lives in handler.ts so it can be exercised directly.
 */
import { envOptional, logEvent, rest } from '../_shared/deletion/common.ts';
import { resolveVtoProvider } from '../vto-generate/providers/index.ts';
import { readVtoFeatureConfig } from '../vto-generate/vtoFeatureControl.ts';
import { createVtoReconcilerDeps } from '../vto-generate/vtoReconciler.ts';
import { handleVtoReconcile, sha256Hex, type VtoReconcileEntrypointDeps } from './handler.ts';

const deps: VtoReconcileEntrypointDeps = {
  async expectedSecretDigest() {
    const secret = envOptional('VTO_RECONCILE_SECRET');
    return secret ? await sha256Hex(secret) : null;
  },
  async readControl() {
    const response = await rest('app_config?key=eq.vto_reconciliation&select=value', { method: 'GET' });
    if (!response.ok) return null;
    const rows = await response.json();
    if (!Array.isArray(rows)) return null;
    const value = rows[0]?.value as Record<string, unknown> | undefined;
    return { enabled: value?.enabled === true, maxPollsPerPass: value?.max_polls_per_pass };
  },
  async reconcilerDeps() {
    // Independent of the customer kill switch: turning try-on OFF must not
    // strand attempts a provider already accepted.
    const { provider } = await readVtoFeatureConfig();
    const selection = resolveVtoProvider({ providerId: provider });
    return selection.ok ? createVtoReconcilerDeps(selection.provider, { log: logEvent }) : null;
  },
};

Deno.serve((req: Request) => handleVtoReconcile(req, deps));
