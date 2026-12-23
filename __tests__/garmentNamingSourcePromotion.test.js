'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const P = require('./helpers/build42GarmentNamingPromotion');

const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const lf = (file) => fs.readFileSync(path.join(P.root, file), 'utf8').replace(/\r\n/g, '\n');

test('garment naming: the mobile copies are the exact reviewed backend bytes', () => {
  const record = P.readRecord();
  assert.equal(record.sha, 'a8b9a10fad9cf0721c91ec7535fc12770f5542e0');
  assert.deepEqual(record.backendChange, { pr: 819, head: '28c13cc908b475cf5326a793da3f97aae0de4c2c' });
  assert.deepEqual(record.files, P.files);
  for (const file of P.files) {
    const approved = P.digestAt(record.sha, file);
    assert.equal(P.digestAt(record.backendChange.head, file), approved, file + ' is unchanged since its review');
    assert.equal(record.approvedDigests[file], approved, file);
    assert.equal(record.priorDigests[file], P.digestAt(record.priorSha, file), file + ' prior digest');
    assert.equal(hash(lf(file)), approved, file + ' differs from the reviewed bytes');
  }
});

test('garment naming: the advance refuses any other starting point', () => {
  const rows = [{ name: 'x', files: [{ path: P.files[0], sha256: '0'.repeat(64), bundle: true }] }];
  assert.throws(() => P.garmentNamingFunctionAdvance(rows), assert.AssertionError);
  assert.throws(() => P.garmentNamingFunctionRewind(rows), assert.AssertionError);
  const other = [{ name: 'y', files: [{ path: 'supabase/functions/y/index.ts', sha256: 'a', bundle: true }] }];
  assert.deepEqual(P.garmentNamingFunctionAdvance(other), other);
});
