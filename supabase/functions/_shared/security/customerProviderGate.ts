/**
 * Customer gate for small paid-provider lookups (VAL-01).
 *
 * The gateway's verify_jwt check is not a customer check: the public app key is
 * a valid project JWT and passes it. These two steps run in the function itself,
 * before any paid request:
 *
 *   1. authorizeCustomer      -- a real, signed-in, active account
 *   2. reserveProviderLookup  -- the per-customer limit already configured for
 *                                the function in provider_request_limits
 *
 * Both fail closed.
 */
import {
  assertAccountActive,
  env,
  isEligibleAccountActor,
  json,
  logEvent,
  requireUser,
} from '../deletion/common.ts';
import { computeRequestFingerprint, reserveProviderRequest } from './quota.ts';

export interface AuthorizedCustomer {
  id: string;
  accessToken: string;
}

/** Returns the verified customer, or the refusal to send back. */
export async function authorizeCustomer(req: Request): Promise<AuthorizedCustomer | Response> {
  try {
    const user = await requireUser(req);
    if (!isEligibleAccountActor(user)) return json({ error: 'Authentication required' }, 401);
    await assertAccountActive(user.id);
    return { id: user.id, accessToken: user.accessToken };
  } catch (error) {
    if (error instanceof Response) return error;
    return json({ error: 'Service temporarily unavailable' }, 503);
  }
}

async function supabaseClient(key: string, bearer?: string) {
  const { createClient } = await import('npm:@supabase/supabase-js@2.105.4');
  return createClient(env('SUPABASE_URL'), key, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    ...(bearer ? { global: { headers: { Authorization: `Bearer ${bearer}` } } } : {}),
  });
}

/**
 * Reserves one lookup. Returns `settle`, to call once the paid request has been
 * made, or the refusal to send back.
 */
export async function reserveProviderLookup(
  customer: AuthorizedCustomer,
  functionName: string,
  providerCategory: string,
  target: string,
): Promise<{ settle: () => Promise<void> } | Response> {
  try {
    const client = await supabaseClient(env('SUPABASE_ANON_KEY'), customer.accessToken);
    const outcome = await reserveProviderRequest(client as never, {
      functionName,
      providerCategory,
      requestId: crypto.randomUUID(),
      requestFingerprint: await computeRequestFingerprint([functionName, customer.id, target]),
    });
    if (!outcome.ok) throw new Error('reservation_unavailable');
    // A replayed reservation belongs to the request already in progress; it is
    // not permission for a second paid call.
    if (!outcome.value.allowed || outcome.value.reason === 'duplicate_replay' || !outcome.value.reservationId) {
      const refusal = json({ error: 'Rate limited — retry later' }, 429);
      refusal.headers.set('Retry-After', String(outcome.value.retryAfterSeconds ?? 15));
      return refusal;
    }
    const reservationId = outcome.value.reservationId;
    return {
      settle: async () => {
        try {
          const service = await supabaseClient(env('SUPABASE_SERVICE_ROLE_KEY'));
          const { data, error } = await service.rpc('settle_provider_request_for_actor', {
            p_user_id: customer.id,
            p_reservation_id: reservationId,
            p_function_name: functionName,
            // Once sent, the request may have been charged, so it always counts.
            p_billable: true,
          });
          if (error || data !== true) throw new Error('settlement_pending');
        } catch {
          // Unsettled reservations still count toward the customer's limit.
          logEvent('provider_lookup_settlement_pending', { functionName });
        }
      },
    };
  } catch {
    logEvent('provider_lookup_reservation_unavailable', { functionName });
    return json({ error: 'Service temporarily unavailable' }, 503);
  }
}
