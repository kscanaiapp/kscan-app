import { isDeepStrictEqual } from 'node:util';

/**
 * Used by people who cannot sign in: a deleted account has no session. Requiring one would
 * lock them out, so the anonymous probe must instead get the function's own refusal. The
 * probe carries no token, receipt or email, so each answers before reading any account.
 */
const PUBLIC_BY_DESIGN = {
  'deletion-status': { statuses: [400], body: { error: 'invalid_request' } },
  'restore-account': { statuses: [400], body: { error: 'Invalid or expired restoration link' } },
  // The same answer whether or not an account exists.
  'resend-restoration-email': { statuses: [200], body: { status: 'ok',
    message: 'If an eligible deletion request exists for that email, a restoration message has been sent.' } },
  'staging-health': { statuses: [405], body: { status: 'unhealthy', environment: 'staging', service: 'kscan-backend', error: 'method_not_allowed' } },
};

/** Bounded, provider-free checks. These do not certify authenticated paid Scanner behavior. */
export async function checkProductionContract({ functionName, url, anonKey, verifyJwt, fetchImpl = fetch }) {
  const endpoint = `${url.replace(/\/$/, '')}/functions/v1/${functionName}`;
  // option-c-confirmation is mobile-only by design: it has no CORS path and
  // answers every method but GET/POST with its own 405 `invalid_request`. That
  // body proves the deployed function (not the gateway) answered; a CORS 2xx
  // from it would itself be a regression.
  const reachable = functionName === 'option-c-confirmation'
    ? { name: 'reachable', method: 'OPTIONS', statuses: [405], error: 'invalid_request' }
    : { name: 'reachable', method: 'OPTIONS', statuses: [200, 204] };
  const open = verifyJwt === false && Object.hasOwn(PUBLIC_BY_DESIGN, functionName) ? PUBLIC_BY_DESIGN[functionName] : null;
  const probes = [reachable,
    { name: open ? 'public_refusal' : 'unauthorized', method: 'POST', statuses: open?.statuses ?? [401, 403], exact: open?.body,
      // No image, text, identification or search evidence: cannot invoke a provider even if routing regresses.
      body: JSON.stringify({ requestMode: 'commerce_only', mode: 'text' }) }];
  if (functionName === 'scan-identify' && verifyJwt === false) probes.push(
    { name: 'invalid_json', method: 'POST', body: '{', statuses: [400], error: 'Invalid JSON' },
    { name: 'unsupported_contract', method: 'POST', body: JSON.stringify({ contractVersion: 'deployment-probe-unsupported' }),
      statuses: [400], code: 'UNSUPPORTED_CONTRACT_VERSION' });
  const results = [];
  for (const probe of probes) {
    try {
      const response = await fetchImpl(endpoint, {
        method: probe.method, headers: { apikey: anonKey, 'Content-Type': 'application/json' },
        ...(probe.body ? { body: probe.body } : {}), signal: AbortSignal.timeout(15000),
      });
      const body = await response.text();
      const sensitive = body.length > 8192 || /service_role|eyJ[a-zA-Z0-9_-]{10}|sbp_|sb_secret_|password|BOOT_ERROR/i.test(body);
      let contract = true;
      if (probe.exact) {
        try { contract = isDeepStrictEqual(JSON.parse(body), probe.exact); } catch { contract = false; }
      }
      if (probe.error || probe.code) {
        try { const parsed = JSON.parse(body); contract = probe.error ? parsed.error === probe.error :
          (parsed.error?.code ?? parsed.errorCode ?? parsed.error) === probe.code; }
        catch { contract = false; }
      }
      results.push({ name: probe.name, status: response.status,
        ok: probe.statuses.includes(response.status) && !sensitive && contract,
        sensitiveFieldsExposed: sensitive, responseContract: contract });
    } catch { results.push({ name: probe.name, ok: false, error: 'Bounded contract probe failed' }); }
  }
  return { ok: results.every((result) => result.ok), probes: results, paid_provider_calls: 0,
    authenticated_scanner_certification: 'UNVERIFIED: authorized actor and provider allocation required' };
}
