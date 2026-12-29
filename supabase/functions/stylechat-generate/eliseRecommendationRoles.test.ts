/**
 * B42-REF-02: a recommendation keeps the role of the garment it is, and a look
 * is an outfit rather than the three highest scores.
 */
import assert from 'node:assert/strict';
import { assignRecommendationRole, rankAndBoundCandidates } from './eliseCompatibilityScoring.ts';
import { normalizeWardrobeCandidate } from './eliseFashionFeatures.ts';
import { buildMultiLooks } from './eliseWardrobeGap.ts';
import type { EliseScoredCandidate, EliseWardrobeCandidate } from './eliseAdviceTypes.ts';

function owned(id: string, title: string, category: string): EliseWardrobeCandidate {
  return normalizeWardrobeCandidate({
    candidateId: `closet:${id}`,
    sourceType: 'closet',
    actorRelationship: 'owned',
    row: { id, title, category },
    canonicalResourceIds: { itemId: id },
  });
}
const scored = (candidate: EliseWardrobeCandidate, total: number): EliseScoredCandidate => ({
  candidate,
  score: {
    total,
    dimensions: {
      categoryRole: 0.5, colorHarmony: 0.5, silhouetteBalance: 0.5, materialTexture: 0.5, formality: 0.5,
      season: 0.5, occasion: 0.5, signatureStyle: 0.5, ownershipPriority: 1, redundancyPenalty: 0.7,
    },
    reasons: [],
    warnings: [],
  },
  recommendationRole: 'primary',
});

const BLAZER = owned('blazer', 'Navy wool blazer', 'blazer');
const SHIRT = owned('shirt', 'White oxford shirt', 'oxford shirt');
const TROUSERS = owned('trousers', 'Cream trousers', 'trousers');
const LOAFERS = owned('loafers', 'Black loafers', 'loafers');
const SNEAKERS = owned('sneakers', 'White low-top sneakers', 'low-top sneakers');
const DRESS = owned('dress', 'Black slip dress', 'slip dress');
const BELT = owned('belt', 'Brown belt', 'belt');

Deno.test('a shoe question labels only shoes as shoes', () => {
  const roles = rankAndBoundCandidates({
    focus: { evidenceId: null, actorRelationship: 'owned', candidate: TROUSERS, resolution: 'closet_text_match' },
    candidates: [BLAZER, SHIRT, LOAFERS, SNEAKERS],
    intent: 'shoe_pairing',
  }).map((entry) => [entry.candidate.candidateId, entry.recommendationRole]);
  assert.deepEqual(roles.filter(([, role]) => role === 'shoe').map(([id]) => id).sort(), ['closet:loafers', 'closet:sneakers']);
  assert.equal(roles.find(([id]) => id === 'closet:blazer')?.[1], 'layer');
});

Deno.test('an accessory or layering question does not relabel other garments', () => {
  assert.equal(assignRecommendationRole('accessory_pairing', BELT, 0), 'accessory');
  assert.equal(assignRecommendationRole('accessory_pairing', SHIRT, 1), 'alternative');
  assert.equal(assignRecommendationRole('layering_advice', BLAZER, 0), 'layer');
  assert.equal(assignRecommendationRole('layering_advice', LOAFERS, 1), 'shoe');
  assert.equal(assignRecommendationRole('layering_advice', TROUSERS, 1), 'alternative');
});

Deno.test('a garment whose type is unknown still takes the role the question asked for', () => {
  const unknown = owned('mystery', 'Gift from Ana', 'other');
  assert.equal(unknown.layeringRole, null);
  assert.equal(assignRecommendationRole('shoe_pairing', unknown, 0), 'shoe');
  assert.equal(assignRecommendationRole('accessory_pairing', unknown, 0), 'accessory');
  assert.equal(assignRecommendationRole('layering_advice', unknown, 0), 'layer');
});

const ids = (looks: ReturnType<typeof buildMultiLooks>, index = 0) => looks![index].candidateIds;

Deno.test('the first look is a wearable outfit when shoes are owned, even if a layer scores higher', () => {
  const looks = buildMultiLooks({
    intent: 'build_outfit',
    shortlist: [scored(BLAZER, 0.9), scored(SHIRT, 0.88), scored(TROUSERS, 0.86), scored(LOAFERS, 0.6)],
    wardrobeGap: null,
    conciergeV1: true,
  });
  assert.deepEqual([...ids(looks)].sort(), ['closet:loafers', 'closet:shirt', 'closet:trousers']);
});

Deno.test('a dress look takes shoes before a layer', () => {
  const looks = buildMultiLooks({
    intent: 'build_outfit',
    shortlist: [scored(DRESS, 0.9), scored(BLAZER, 0.88), scored(BELT, 0.87), scored(LOAFERS, 0.6)],
    wardrobeGap: null,
    conciergeV1: true,
  });
  assert.equal(ids(looks).includes('closet:dress'), true);
  assert.equal(ids(looks).includes('closet:loafers'), true);
});

Deno.test('a layer still completes a look when no shoes are owned', () => {
  const looks = buildMultiLooks({
    intent: 'build_outfit',
    shortlist: [scored(BLAZER, 0.9), scored(SHIRT, 0.88), scored(TROUSERS, 0.86)],
    wardrobeGap: null,
    conciergeV1: true,
  });
  assert.deepEqual([...ids(looks)].sort(), ['closet:blazer', 'closet:shirt', 'closet:trousers']);
});

Deno.test('with Concierge off the order of the shortlist is untouched', () => {
  const looks = buildMultiLooks({
    intent: 'build_outfit',
    shortlist: [scored(BLAZER, 0.9), scored(SHIRT, 0.88), scored(TROUSERS, 0.86), scored(LOAFERS, 0.6)],
    wardrobeGap: null,
  });
  assert.deepEqual(ids(looks), ['closet:blazer', 'closet:shirt', 'closet:trousers']);
});
