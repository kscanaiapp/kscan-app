// Capability objects stay in memory. JSON persistence of an analysis carries
// neither the signed token nor a reusable handoff. A reloaded object has no entry.
const version = 'scanner_contextual_intelligence_v2';
const labels = {
  verified_exact: 'Verified exact product',
  strong_visual_match: 'Strong visual alternative',
  same_silhouette: 'Similar silhouette',
  similar_color_or_texture: 'Similar color or texture',
  similar_aesthetic: 'Similar aesthetic',
  category_alternative: 'Category alternative',
  unsupported: 'Match not established',
};
const term = (v: unknown) =>
  typeof v === 'string' && /^[a-z][a-z_-]{0,31}$/i.test(v) ? v.replace(/_/g, ' ') : '';
const evidence = new Set([
  'observed',
  'tentative',
  'supported_inference',
  'customer_provided',
  'verified_product_metadata',
]);
const groups = new Set([
  'garment_type',
  'color_dominant',
  'pattern',
  'silhouette',
  'proportion',
  'surface',
  'construction',
  'layering_role',
]);
const actions = ['same_silhouette', 'pre_owned'] as const;
export type Change = typeof actions[number];

export function matchEvidence(block: any) {
  const byProduct = new Map<string, string>();
  const rows = block?.matchExplanations;
  if (block?.contractVersion !== version || !Array.isArray(rows) || rows.length > 10) return byProduct;
  for (const r of rows) {
    if (
      !r || typeof r.productId !== 'string' || !r.productId || r.productId.length > 80 ||
      typeof r.matchClass !== 'string' || !Object.hasOwn(labels, r.matchClass)
    ) continue;
    const label = labels[r.matchClass as keyof typeof labels];
    byProduct.set(r.productId, byProduct.has(r.productId) ? 'Match not established' : label);
  }
  return byProduct;
}

export function listingNotes(block: any) {
  const notes = new Map<string, string>();
  const rows = block?.matchExplanations;
  if (block?.contractVersion !== version || !Array.isArray(rows) || rows.length > 10) return notes;
  for (const row of rows) {
    const id = row?.productId;
    if (typeof id !== 'string' || !id || id.length > 80) continue;
    const describe = (items: unknown) =>
      Array.isArray(items) ? items.slice(0, 3).map(term).filter(Boolean).join(', ') : '';
    const agreed = describe(row.agreed), conflicts = describe(row.conflicts);
    const group = Array.isArray(block.resultGroups) &&
      block.resultGroups.slice(0, 10).find((g: any) =>
        g?.kind === 'same_listing' && /^L[0-9]{1,2}$/.test(g.key) && Array.isArray(g.productIndexes) &&
        g.productIndexes.length > 1 && g.productIndexes.length <= 10 && g.productIndexes.includes(row.index)
      );
    notes.set(
      id,
      notes.has(id) ? '' : [
        agreed && 'Similar: ' + agreed,
        conflicts && 'Differs: ' + conflicts,
        group && 'Repeated listing ' + group.key,
      ].filter(Boolean).join(' · '),
    );
  }
  return notes;
}

export function projectScan(raw: any, actor: string) {
  const b = raw?.scannerContextualIntelligence;
  const g = b?.selectedGarment;
  if (
    !actor || b?.contractVersion !== version || !g || !g.reference ||
    (g.reference.scanId != null && g.reference.scanId !== raw.scanId) ||
    !Array.isArray(g.attributes) || g.attributes.length > 40
  ) return null;
  const details: string[] = [];
  for (const a of g.attributes) {
    if (!groups.has(a?.group) || !evidence.has(a.evidence) || !term(a.value)) continue;
    details.push(term(a.group) + ' · ' + term(a.value) + ' (' + term(a.evidence) + ')');
  }
  const components = b.outfitContext?.components;
  const roles = Array.isArray(components)
    ? components.slice(0, 8).map((c) => term(c?.role)).filter(Boolean)
    : [];
  const token = b.refinementContext?.token;
  const changes = typeof token === 'string' && token.length > 0 && token.length <= 4096 &&
      Array.isArray(b.refinementCapabilities)
    ? actions.filter((action) =>
      b.refinementCapabilities.slice(0, 24)
        .some((c: any) => c?.action === action && c.available === true)
    )
    : [];
  const same = Array.isArray(b.resultGroups)
    ? b.resultGroups.slice(0, 10).filter((r: any) =>
      r?.kind === 'same_listing' &&
      Array.isArray(r.productIndexes) && r.productIndexes.length > 1
    ).length
    : 0;
  const category = term(g.garmentType) || term(g.category);
  return {
    actor,
    scanId: g.reference.scanId,
    candidateId: g.reference.candidateId,
    category,
    details: details.slice(0, 8),
    roles,
    matches: matchEvidence(b),
    notes: listingNotes(b),
    same,
    changes,
    token: changes.length ? token : null,
    expires: Date.parse(b.refinementContext?.expiresAt),
  };
}

export type ScanReview = NonNullable<ReturnType<typeof projectScan>>;
const active = new WeakMap<object, ScanReview>();
export function retainScan(raw: unknown, actor: string) {
  const review = projectScan(raw, actor);
  if (!review) return undefined;
  const key = {};
  active.set(key, review);
  return key;
}
export function currentScan(key: object | undefined, actor: string) {
  const value = key && active.get(key);
  return value?.actor === actor ? value : null;
}
export function refinementBody(review: ScanReview, actor: string, action: Change, now: number) {
  if (
    review.actor !== actor || !review.token || !(review.expires > now) || !review.changes.includes(action)
  ) return null;
  return { requestMode: 'commerce_only', refinement: { contextToken: review.token, changes: [{ action }] } };
}

export function scanStylingDraft(review: ScanReview) {
  return [
    'How can I style this ' + (review.category || 'piece') + ' with items I already own?',
    ...review.details.slice(0, 4),
    review.roles.length ? 'Outfit context: ' + review.roles.join(', ') : '',
    'These are scan clues. Please respect my exclusions.',
  ].filter(Boolean).join(' ');
}
