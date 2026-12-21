/** Projection of an already resolved plan. No credentials, tools or generation callbacks. */
import {
  ELISE_VTO_REPLACEMENT_COLORS,
  ELISE_VTO_REPLACEMENT_CONTEXT_CONTRACT_VERSION,
  validateEliseVtoReplacementIntent,
} from '../stylechat-generate/eliseVtoReplacementIntent.ts';
import {
  type VtoFailureCode,
  type VtoGarmentSlot as Slot,
  type VtoProviderBottomGarment,
} from './vtoContract.ts';
import { inspectVtoInput } from './vtoResultValidation.ts';

export const VERSION = 'vto_integrated_intelligence_v1';

export function recovery(code: VtoFailureCode) {
  switch (code) {
    case 'invalid_person_input':
      return 'choose_clear_person_photo';
    case 'invalid_garment_input':
      return 'reselect_complete_garment';
    case 'unsupported_category':
      return 'select_supported_combination';
    case 'request_in_flight':
      return 'wait_for_pending_request';
    case 'authorization_failed':
      return 'check_access';
    case 'entitlement_required':
    case 'quota_exhausted':
      return 'check_allowance';
    case 'invalid_output':
    case 'result_unavailable':
      return 'review_result_availability';
    case 'provider_timeout':
    case 'provider_busy':
    case 'provider_unavailable':
      return 'check_again_later';
    default:
      return 'review_request';
  }
}

// A hint can narrow a selection, never supply an id, fetch a product or initiate a job.
export function interpret(text: unknown, slots: Slot[], suggestion?: unknown) {
  if (typeof text !== 'string' || text.length > 320) return null;
  const context = { slots, hasOriginal: false };
  const proposed = suggestion === undefined
    ? null
    : validateEliseVtoReplacementIntent(suggestion, context)?.intent;
  if (suggestion !== undefined && !proposed) return null;
  const message = text.trim().toLowerCase();
  if (/\b(compare|previous|before and after)\b/.test(message)) return { action: 'compare_existing' };
  if (/\b(how|requirements)\b/.test(message)) return { action: 'explain' };
  const wantsChange = /\b(replace|swap|different|change|instead)\b/.test(message);
  const targetClause = message.split(/\b(?:but )?keep\b/)[0] || message;
  const roles: Slot[] = [];
  if (/\b(top|jacket|blazer|shirt|coat)\b/.test(targetClause)) roles.push('top');
  if (/\b(trousers|pants|skirt|bottom)\b/.test(targetClause)) roles.push('bottom');
  if (/\b(dress|jumpsuit)\b/.test(targetClause)) roles.push('full_body');
  if (/\b(shoes?|bag|handbag|jewelry|accessories)\b/.test(message)) return { action: 'review_unsupported' };
  if (wantsChange || proposed) {
    const colors = ELISE_VTO_REPLACEMENT_COLORS.filter((c) => message.split(/\W+/).includes(c));
    if (
      colors.length > 1 ||
      (colors.length && proposed?.kind === 'change_color' && proposed.color !== colors[0])
    ) {
      return { action: 'clarify' };
    }
    const target = roles.length === 1
      ? roles[0]
      : roles.length === 0
      ? slots.find((s) => proposed?.kind === 'replace_' + s)
      : undefined;
    if (
      !target || !slots.includes(target) ||
      (proposed?.kind.startsWith('replace_') && proposed.kind !== 'replace_' + target)
    ) {
      return {
        action: 'clarify',
        suggestion: proposed,
        keepSilhouette: /keep (?:the )?silhouette/.test(message),
      };
    }
    return {
      action: 'replace',
      target,
      preserve: slots.filter((s) => s !== target),
      suggestion: proposed,
      requestedColor: proposed?.kind === 'change_color' ? proposed.color : colors[0] ?? null,
      keepSilhouette: /keep (?:the )?silhouette/.test(message),
      requiresOriginalReview: true,
      method: 'full_image',
    };
  }
  if (roles.some((s) => !slots.includes(s))) return { action: 'clarify' };
  if (/\b(second|third|first)\b/.test(message)) {
    return {
      action: 'select_recommendation',
      cardNumber: /\bsecond\b/.test(message) ? 2 : /\bthird\b/.test(message) ? 3 : 1,
    };
  }
  if (/\b(outfit|look)\b/.test(message) && slots.length === 1 && slots[0] !== 'full_body') {
    return { action: 'confirm_components' };
  }
  return {
    action: slots.length === 1 ? 'single' : 'outfit',
    preferOwned: /\b(own|owned|closet)\b/.test(message),
  };
}

type Plan = {
  slot: Slot;
  canonicalCategory: string;
  garmentDataUri?: string;
  bottomGarment?: VtoProviderBottomGarment;
};
export function describePlan(plan: Plan, person: string, text: unknown, suggestion: unknown) {
  const pieces = [
    { slot: plan.slot, category: plan.canonicalCategory, input: inspectVtoInput(plan.garmentDataUri) },
    ...(plan.bottomGarment
      ? [{
        slot: 'bottom' as const,
        category: plan.bottomGarment.canonicalCategory,
        input: inspectVtoInput(plan.bottomGarment.garmentDataUri),
      }]
      : []),
  ];
  const slots = pieces.map((p) => p.slot);
  const intent = interpret(text, slots, suggestion);
  const photo = inspectVtoInput(person);
  const invalid: VtoFailureCode | null = photo.status === 'invalid'
    ? 'invalid_person_input'
    : pieces.some((p) => p.input.status === 'invalid')
    ? 'invalid_garment_input'
    : null;
  return {
    invalid,
    contractVersion: VERSION,
    intent,
    pieces,
    photo,
    renderability: invalid ? 'correct_input' : 'selected_slots_only',
    requiresExplicitGeneration: true,
    autoGenerate: false,
    appearancePreservation: 'unverified',
    fit: 'not_assessed',
    quality: { visual: 'not_assessed', technical: 'pending' },
    eliseContext: {
      contractVersion: ELISE_VTO_REPLACEMENT_CONTEXT_CONTRACT_VERSION,
      slots,
      hasOriginal: false,
    },
  };
}

export function resultContext(plan: ReturnType<typeof describePlan>, finding?: unknown) {
  const mismatch = finding === 'possible_color_difference' || finding === 'possible_missing_garment'
    ? finding
    : null;
  return {
    ...plan,
    quality: {
      technical: 'container_validated',
      visual: mismatch ? 'customer_reported' : 'not_assessed',
      finding: mismatch,
    },
    refinementOptions: mismatch
      ? ['review_reference', 'change_selection']
      : ['review_result', 'change_selection'],
  };
}
