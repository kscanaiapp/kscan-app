'use strict';
// Build 42 garment naming: the manifest advance after the skirt convergence.
// Moves exactly the two files named in the promotion record, in every function
// that contains them, from the recorded prior digest to the recorded backend
// bytes. Nothing else in any row moves.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { aggregateHash } = require('../../scripts/edge-function-manifest-lib');

const root = path.resolve(__dirname, '..', '..');
const files = [
  'supabase/functions/_shared/scanHelpers.ts',
  'supabase/functions/style-outfit-generate/reasoningContract.ts',
];
const recordPath = 'config/build42-garment-naming-source-promotion.json';
const readRecord = () => JSON.parse(fs.readFileSync(path.join(root, recordPath), 'utf8'));
const digestAt = (sha, file) => crypto.createHash('sha256')
  .update(execFileSync('git', ['show', `${sha}:${file}`], { cwd: root }))
  .digest('hex');

function move(rows, from, to, message) {
  return rows.map((row) => {
    if (!row.files.some((entry) => files.includes(entry.path))) return row;
    const next = structuredClone(row);
    for (const entry of next.files.filter((f) => files.includes(f.path))) {
      assert.equal(entry.sha256, from[entry.path], message);
      entry.sha256 = to[entry.path];
    }
    next.treeHash = aggregateHash(next.files);
    next.bundleHash = aggregateHash(next.files.filter((f) => f.bundle));
    return next;
  });
}
function digests() {
  const record = readRecord();
  assert.deepEqual(record.files, files);
  return { prior: record.priorDigests, approved: Object.fromEntries(files.map((file) => [file, digestAt(record.sha, file)])) };
}
function garmentNamingFunctionAdvance(rows) {
  const { prior, approved } = digests();
  return move(rows, prior, approved, 'the advance starts from the recorded prior digest');
}
/** For a control that starts from the CURRENT manifest: undo this advance, and only from its exact approved bytes. */
function garmentNamingFunctionRewind(rows) {
  const { prior, approved } = digests();
  return move(rows, approved, prior, 'only the exact approved bytes can be stepped back');
}

module.exports = { root, files, readRecord, digestAt, garmentNamingFunctionAdvance, garmentNamingFunctionRewind };
