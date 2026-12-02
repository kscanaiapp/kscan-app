/**
 * Governed Option C confirmation entrypoint (Build 42, final integration item 1).
 *
 * The only customer-reachable Option C surface. It mounts the governed
 * confirmation API (present / decide / revoke / inspect / execute / status) and
 * nothing else: proposal creation stays server-internal to the Elise turn, and
 * there is no natural-language path. verify_jwt = true at the gateway, and the
 * verified Supabase user is re-resolved server-side on every operation.
 *
 * Customer-operation channel (`verifyCustomerOperation`): a Bearer token, the
 * compatible-client capability `oc02-confirmation-v1`, and no browser `Origin`
 * (the released confirmation UI is native only). A missing capability means a
 * client that cannot render the confirmation screen, so it is refused.
 *
 * Kill switches: every stage is read from app_config per request and all are
 * default OFF; with the authorization stage OFF this function answers 404 and
 * opens no database connection.
 */
export const OPTION_C_CLIENT_CAPABILITY = "oc02-confirmation-v1" as const;
export const CLIENT_CAPABILITIES_HEADER = "x-kscan-client-capabilities";

export function clientAdvertisesOptionC(header: string | null): boolean {
  if (typeof header !== "string" || header.length > 256) return false;
  return header.split(",").map((c) => c.trim()).includes(
    OPTION_C_CLIENT_CAPABILITY,
  );
}

export function verifyConfirmationChannel(request: Request): Promise<void> {
  const bearer = /^bearer\s+\S+$/i.test(
    request.headers.get("authorization") ?? "",
  );
  return bearer && !request.headers.has("origin") &&
      clientAdvertisesOptionC(request.headers.get(CLIENT_CAPABILITIES_HEADER))
    ? Promise.resolve()
    : Promise.reject(new Error("not_customer_confirmation_channel"));
}

/** Memoises the verified user for ONE request (all minted principal requests carry the same token). */
export function memoizeByAuthorization<T>(
  resolve: (request: Request) => Promise<T>,
): (request: Request) => Promise<T> {
  const seen = new Map<string, Promise<T>>();
  return (request) => {
    const key = request.headers.get("authorization") ?? "";
    let pending = seen.get(key);
    if (!pending) {
      pending = resolve(request);
      // A failure is never cached; the next call re-verifies.
      pending.catch(() => seen.delete(key));
      seen.set(key, pending);
    }
    return pending;
  };
}

const json = (status: number, body: Record<string, unknown>) =>
  new Response(
    JSON.stringify({ version: OPTION_C_CLIENT_CAPABILITY, ...body, executed: false }),
    {
      status,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    },
  );

export function createOptionCEntrypoint(deps: {
  /** Builds the per-request confirmation handler (fresh memoised identity). */
  handlerFor: () => (request: Request) => Promise<Response>;
  log?: (event: string, fields: Record<string, unknown>) => void;
}) {
  return async function serve(request: Request): Promise<Response> {
    if (request.method !== "GET" && request.method !== "POST") {
      return json(405, { error: "invalid_request" });
    }
    const started = performance.now();
    try {
      const response = await deps.handlerFor()(request);
      deps.log?.("option_c_confirmation", {
        method: request.method,
        status: response.status,
        ms: Math.round(performance.now() - started),
      });
      return response;
    } catch {
      deps.log?.("option_c_confirmation", { method: request.method, status: 503 });
      return json(503, { error: "storage_failure" });
    }
  };
}
