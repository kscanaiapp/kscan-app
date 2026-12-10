'use strict';
// Build 42 skirt convergence (VTO2-D03): the one manifest advance after the
// Watchlist W2 tail. Every historical promotion chain ends in
// watchlistTicketPromotion.functionAdvance, which composes this last, so each
// historical control keeps proving its own rows while this advance proves
// exactly one change: the vto-generate row's vtoEligibility.ts digest moves
// from its recorded prior value to the exact bytes the
// build42SkirtConvergencePromotion record names. Nothing else in any row moves.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { aggregateHash } = require('../../scripts/edge-function-manifest-lib');

const root = path.resolve(__dirname, '..', '..');
const file = 'supabase/functions/vto-generate/vtoEligibility.ts';

function skirtFunctionAdvance(rows) {
  const record = JSON.parse(fs.readFileSync(path.join(root, 'config/build35-premium-value-baseline.json'), 'utf8')).build42SkirtConvergencePromotion;
  assert.ok(record, 'build42SkirtConvergencePromotion record required');
  assert.deepEqual(record.files, [file]);
  const approved = crypto.createHash('sha256')
    .update(execFileSync('git', ['show', `${record.sha}:${file}`], { cwd: root }))
    .digest('hex');
  return rows.map((row) => {
    if (row.name !== 'vto-generate') return row;
    const next = structuredClone(row);
    const entry = next.files.find((f) => f.path === file);
    assert.ok(entry && entry.bundle === true, 'vtoEligibility.ts is a bundled vto-generate file');
    assert.equal(entry.sha256, record.priorDigests[file], 'the advance starts from the recorded prior digest');
    entry.sha256 = approved;
    next.treeHash = aggregateHash(next.files);
    next.bundleHash = aggregateHash(next.files.filter((f) => f.bundle));
    return next;
  });
}

module.exports = { file, skirtFunctionAdvance };
