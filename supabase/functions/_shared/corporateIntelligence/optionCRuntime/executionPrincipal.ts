/**
 * Option C execution principal (item 3 of the final integration plan).
 *
 * OC-02 `handoff` (approved -> consumed) and every OC-03 executor operation
 * require a principal that is SEPARATE from the customer: a customer request,
 * however well authenticated, must never satisfy `verifyHandoffService` or
 * `verifyExecutionPrincipal` by itself.
 *
 * Both Supabase projects are at the user-secret cap, so this principal is not a
 * shared secret. It is an in-process capability: only server code holding this
 * object can mint a principal request, and a minted request is recognised by
 * object identity (a module-private WeakMap), which no HTTP caller can forge,
 * replay or serialise. The minted request carries ONLY the customer's
 * Authorization header, so the executor still authenticates the same verified
 * customer and every OC-02/OC-03 actor-scoped check still applies.
 *
 * Purposes are separate: a request minted for `handoff` cannot execute, and one
 * minted for `execute` cannot hand off.
 */
export type PrincipalPurpose = "handoff" | "execute";

export type ExecutionPrincipal = {
  /** Mint a principal request on behalf of the verified customer of `from`. */
  mint: (from: Request, purpose: PrincipalPurpose) => Request;
  verifyHandoffService: (request: Request) => Promise<void>;
  verifyExecutionPrincipal: (request: Request) => Promise<void>;
};

const INTERNAL_ORIGIN = "https://option-c.internal";

export function createExecutionPrincipal(): ExecutionPrincipal {
  const minted = new WeakMap<Request, PrincipalPurpose>();
  const verify = (purpose: PrincipalPurpose) => (request: Request) =>
    minted.get(request) === purpose
      ? Promise.resolve()
      : Promise.reject(new Error("not_execution_principal"));
  return {
    mint(from, purpose) {
      const headers = new Headers({ "Content-Type": "application/json" });
      const authorization = from.headers.get("authorization");
      if (authorization) headers.set("Authorization", authorization);
      const request = new Request(`${INTERNAL_ORIGIN}/${purpose}`, {
        method: "POST",
        headers,
      });
      minted.set(request, purpose);
      return request;
    },
    verifyHandoffService: verify("handoff"),
    verifyExecutionPrincipal: verify("execute"),
  };
}
