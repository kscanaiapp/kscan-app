const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');

test('Build 35 production ledger snapshot has no unexplained migration drift', async () => {
  const { compareMigrations } = await import('../scripts/staging-deploy-preflight.mjs');
  const { listLocalMigrationVersions } = await import('../scripts/lib/staging-helpers.mjs');
  const { loadLedgerReconciliation } = await import('../scripts/lib/migration-reconciliation.mjs');
  const snapshot = require('../docs/audits/build35-production-ledger-2026-10-13.json');
  const versions = snapshot.migrations.map(row => row.version);
  const currentAuthority = loadLedgerReconciliation(snapshot.projectRef);
  // This fixture is an immutable 2026-10-13 historical snapshot, not today's
  // live Production ledger. Both the November 6 K+ review-access migration
  // and the November 23 VTO replay fence postdate the fixture. Reconstruct
  // as-of authority explicitly; never filter unknown entries by ledger presence,
  // falsify the old snapshot, or weaken live reconciliation.
  const b41 = currentAuthority.reconciled.find(e => e.localVersion === '20261106120000');
  assert.equal(b41?.classification, 'EXACT_CONTENT_RENUMBER');
  assert.deepEqual(b41?.remoteVersions, ['20261106171646']);
  const vtoFence = currentAuthority.reconciled.find(e => e.localVersion === '20261123183230');
  assert.equal(vtoFence?.classification, 'EXACT_CONTENT_RENUMBER');
  assert.equal(vtoFence?.logicalName, 'vto_fence_accepted_task_replay');
  assert.deepEqual(vtoFence?.remoteVersions, ['20261123230821']);
  assert.ok(!versions.includes('20261123230821'));
  const postSnapshot = new Set(['20261106120000', '20261123183230']);
  const authority = {
    ...currentAuthority,
    reconciled: currentAuthority.reconciled.filter(e => !postSnapshot.has(e.localVersion)),
    knownPending: [...currentAuthority.knownPending, {
      localVersion: '20261106120000',
      logicalName: 'kplus_sandbox_review_access',
      disposition: 'KNOWN_FUTURE_UNAPPLIED',
      evidence: 'Historical October 13 snapshot predates the owner-authorized November 6 Production application.',
    }, {
      localVersion: '20261123183230',
      logicalName: 'vto_fence_accepted_task_replay',
      disposition: 'KNOWN_FUTURE_UNAPPLIED',
      evidence: 'Historical October 13 snapshot predates the November 23 Production application.',
    }],
  };
  const report = compareMigrations(listLocalMigrationVersions(), versions, '', authority);
  assert.equal(report.ok, true, JSON.stringify(report.blockers));
  assert.deepEqual(report.unexplainedLocal, []);
  assert.deepEqual(report.unexplainedRemote, []);
  assert.equal(report.approvedSelectedForExecution, 0);
  // Negative control: an undeclared ledger row must still block deployment.
  const corrupt = compareMigrations(listLocalMigrationVersions(), [...versions, '20990101000000'], '', authority);
  assert.equal(corrupt.ok, false);
  assert.ok(corrupt.unexplainedRemote.includes('20990101000000'));
});

test('both reconciliation functions use deterministic UUID selection, never min(uuid)', () => {
  const sql = fs.readFileSync(path.join(root, 'supabase/migrations/20261004231628_fix_kplus_reconciliation_uuid_selection.sql'), 'utf8');
  assert.equal((sql.match(/create or replace function/gi) || []).length, 2);
  assert.equal((sql.match(/array_agg\(g\.id order by g\.id\)/g) || []).length, 2);
  assert.doesNotMatch(sql, /count\(\*\),\s*min\(g\.id\)/i);
});
