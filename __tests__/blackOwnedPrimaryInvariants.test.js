const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const baseline = require('../config/black-owned-discovery-primary-baseline.json');
const vriApproval = require('../config/vri03-primary-integrity-approval.json');
const bobseApproval = require('../config/bobse-primary-integrity-approval.json');
const scanner612Approval = require('../config/scanner-612-primary-integrity-approval.json');
const b42Approval = require('../config/scanner-b42-match-confidence-primary-integrity-approval.json');
const rankingApproval = require('../config/scanner-b42-identity-ranking-primary-integrity-approval.json');
const secondPassApproval = require('../config/scanner-b42-second-pass-shadow-primary-integrity-approval.json');
const depPinApproval = require('../config/scanner-b42-supabase-js-pin-primary-integrity-approval.json');
const contextualV2Approval = require('../config/scanner-b42-contextual-intelligence-v2-primary-integrity-approval.json');
const cxApproval = require('../config/scanner-b42-customer-experience-primary-integrity-approval.json');
const recoveryApproval = require('../config/scanner-b42-recognition-recovery-primary-integrity-approval.json');
const namesApproval = require('../config/scanner-b42-garment-names-primary-integrity-approval.json');
const digest = (source) => crypto.createHash('sha256').update(source).digest('hex');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');

/**
 * B42-SCAN-02 identity ranking is an exact-digest record for a file pinned only
 * by the original baseline. Reversing exactly its listed edits (each once) must
 * reproduce the baseline bytes, so it cannot hide any other relevance change.
 */
function restoreIdentityRanking(file, source, approvedSha256, historicalHash) {
  const record = rankingApproval.approvedFiles[file];
  assert.equal(digest(source), approvedSha256, 'unapproved identity-ranking Scanner source drift: ' + file);
  let out = source;
  for (const edit of record.edits) {
    assert.equal(out.split(edit.to).length - 1, 1, 'identity-ranking edit must occur exactly once: ' + file);
    out = out.replace(edit.to, edit.from);
  }
  assert.equal(digest(out), historicalHash, 'identity-ranking record hides additional edits: ' + file);
  return out;
}

/**
 * B42 match confidence is an additive record chained AFTER #612. Reversing
 * exactly its listed edits (each must occur once) must reproduce the
 * #612-approved bytes, so it cannot hide any other entrypoint change.
 */
function stripB42(file, source) {
  const record = b42Approval.approvedFiles[file];
  if (!record) return source;
  let out = source;
  for (const edit of record.edits) {
    assert.equal(out.split(edit.to).length - 1, 1, 'B42 edit must occur exactly once: ' + file);
    out = out.replace(edit.to, edit.from);
  }
  return out;
}

/**
 * B42 VI 2.0 second-pass SHADOW is an additive record chained AFTER the B42
 * match-confidence record. Reversing exactly its listed edits (each must occur
 * once) must reproduce the match-confidence-approved bytes, so it cannot hide
 * any other Scanner entrypoint change.
 */
function stripSecondPass(file, source) {
  const record = secondPassApproval.approvedFiles[file];
  if (!record) return source;
  let out = source;
  for (const edit of record.edits) {
    assert.equal(out.split(edit.to).length - 1, 1, 'second-pass edit must occur exactly once: ' + file);
    out = out.replace(edit.to, edit.from);
  }
  return out;
}

function restoreSecondPass(file, source, approvedSha256) {
  assert.equal(digest(source), approvedSha256, 'unapproved second-pass Scanner source drift: ' + file);
  const restored = stripSecondPass(file, source);
  assert.equal(digest(restored), b42Approval.approvedFiles[file].approvedSha256,
    'second-pass record hides additional edits: ' + file);
  return restored;
}

/**
 * Build 42 dependency reproducibility: an exact-digest record chained AFTER the
 * second-pass shadow record. Its ONLY edit is the supabase-js module specifier
 * (floating `@2` -> governed exact `@2.105.4`). Reversing it (exactly once)
 * must reproduce the second-pass-approved bytes, so it cannot hide any other
 * Scanner entrypoint change.
 */
function stripDepPin(file, source) {
  const record = depPinApproval.approvedFiles[file];
  if (!record) return source;
  let out = source;
  for (const edit of record.edits) {
    assert.equal(out.split(edit.to).length - 1, 1, 'dependency-pin edit must occur exactly once: ' + file);
    out = out.replace(edit.to, edit.from);
  }
  return out;
}

function restoreDepPin(file, source, approvedSha256) {
  assert.equal(digest(source), approvedSha256, 'unapproved dependency-pin Scanner source drift: ' + file);
  const restored = stripDepPin(file, source);
  assert.equal(digest(restored), secondPassApproval.approvedFiles[file].approvedSha256,
    'dependency-pin record hides additional edits: ' + file);
  return restored;
}

/**
 * Scanner Contextual Intelligence V2: an exact-digest record chained AFTER the
 * dependency-pin record. Its edits are pure insertions behind a default-OFF
 * flag. Reversing them (each exactly once) must reproduce the dependency-pin-
 * approved bytes, so the record cannot hide any other entrypoint change.
 */
function stripContextualV2(file, source) {
  const record = contextualV2Approval.approvedFiles[file];
  if (!record) return source;
  let out = source;
  for (const edit of record.edits) {
    assert.equal(out.split(edit.to).length - 1, 1, 'contextual-intelligence-v2 edit must occur exactly once: ' + file);
    out = out.replace(edit.to, edit.from);
  }
  return out;
}

function restoreContextualV2(file, source, approvedSha256) {
  assert.equal(digest(source), approvedSha256, 'unapproved contextual-intelligence-v2 Scanner source drift: ' + file);
  const restored = stripContextualV2(file, source);
  assert.equal(digest(restored), depPinApproval.approvedFiles[file].approvedSha256,
    'contextual-intelligence-v2 record hides additional edits: ' + file);
  return restored;
}

/**
 * The Build 42 customer-experience record sits below the recognition-recovery one: it chains AFTER
 * contextual-intelligence-v2 for the entrypoint and AFTER BOBSE for the commerce
 * router. Reversing exactly its listed edits (each once) must reproduce the
 * previously approved bytes, so it cannot hide any other Scanner change.
 */
function stripCx(file, source) {
  const record = cxApproval.approvedFiles[file];
  if (!record) return source;
  let out = source;
  for (const edit of record.edits) {
    assert.equal(out.split(edit.to).length - 1, 1, 'customer-experience edit must occur exactly once: ' + file);
    out = out.replace(edit.to, () => edit.from);
  }
  return out;
}

function restoreCx(file, source, approvedSha256 = cxApproval.approvedFiles[file]?.approvedSha256) {
  if (!cxApproval.approvedFiles[file]) return source;
  assert.equal(digest(source), approvedSha256, 'unapproved customer-experience Scanner source drift: ' + file);
  const restored = stripCx(file, source);
  assert.equal(digest(restored), cxApproval.approvedFiles[file].priorSha256,
    'customer-experience record hides additional edits: ' + file);
  return restored;
}

/**
 * The B42-REF-02 garment-names record is the outermost layer: it chains AFTER
 * recognition-recovery for the entrypoint and AFTER customer-experience for the
 * commerce router. Same rule: reversing exactly its listed edits must reproduce
 * the bytes approved before.
 */
function stripNames(file, source) {
  const record = namesApproval.approvedFiles[file];
  if (!record) return source;
  let out = source;
  for (const edit of record.edits) {
    assert.equal(out.split(edit.to).length - 1, 1, 'garment-names edit must occur exactly once: ' + file);
    out = out.replace(edit.to, () => edit.from);
  }
  return out;
}

function restoreNames(file, source, approvedSha256 = namesApproval.approvedFiles[file]?.approvedSha256) {
  if (!namesApproval.approvedFiles[file]) return source;
  assert.equal(digest(source), approvedSha256, 'unapproved garment-names Scanner source drift: ' + file);
  const restored = stripNames(file, source);
  assert.equal(digest(restored), namesApproval.approvedFiles[file].priorSha256,
    'garment-names record hides additional edits: ' + file);
  return restored;
}

/**
 * The B42-REF-02 recognition-recovery record sits below the garment-names one and chains
 * AFTER the customer-experience record, for the entrypoint only. Same rule:
 * reversing exactly its listed edits must reproduce the bytes approved before.
 */
function stripRecovery(file, source) {
  const record = recoveryApproval.approvedFiles[file];
  if (!record) return source;
  let out = source;
  for (const edit of record.edits) {
    assert.equal(out.split(edit.to).length - 1, 1, 'recognition-recovery edit must occur exactly once: ' + file);
    out = out.replace(edit.to, () => edit.from);
  }
  return out;
}

function restoreRecovery(file, source, approvedSha256 = recoveryApproval.approvedFiles[file]?.approvedSha256) {
  if (!recoveryApproval.approvedFiles[file]) return source;
  assert.equal(digest(source), approvedSha256, 'unapproved recognition-recovery Scanner source drift: ' + file);
  const restored = stripRecovery(file, source);
  assert.equal(digest(restored), recoveryApproval.approvedFiles[file].priorSha256,
    'recognition-recovery record hides additional edits: ' + file);
  return restored;
}

function restoreScanner612(file, source, approvedSha256) {
  assert.equal(digest(source), approvedSha256, 'unapproved B42 Scanner source drift: ' + file);
  const restored = stripB42(file, source);
  assert.equal(digest(restored), scanner612Approval.approvedFiles[file].approvedSha256,
    'B42 record hides additional edits: ' + file);
  return restored;
}

/**
 * #612 is an additive record chained AFTER BOBSE. Reversing exactly its listed
 * edits (each must occur once) must reproduce the BOBSE-pinned bytes, so the
 * exception cannot hide any other change to the primary Scanner entrypoint.
 */
function stripScanner612(file, source) {
  const record = scanner612Approval.approvedFiles[file];
  if (!record) return source;
  let out = source;
  for (const edit of record.edits) {
    assert.equal(out.split(edit.to).length - 1, 1, '#612 edit must occur exactly once: ' + file);
    out = out.replace(edit.to, edit.from);
  }
  return out;
}

/**
 * The original secondary-discovery baseline is IMMUTABLE. H1-H4b are separately
 * approved scanner improvements, so only their exact source digests may differ.
 * BOBSE's explicitly requested ordinary-search integration has a separate
 * exact-digest record. Neither historical nor VRI-03 snapshots are rewritten.
 * Any edit outside those three named files still fails against the original pin.
 */
test('Black-owned baseline remains pinned; VRI-03 scanner exceptions are byte-exact and named', () => {
  const allowed = [
    'supabase/functions/scan-identify/index.ts',
    'supabase/functions/scan-identify/scanCommerceRouter.ts',
  ];
  assert.deepEqual(Object.keys(vriApproval.approvedFiles).sort(), allowed.sort());
  assert.equal(vriApproval.baseCommit, 'dd82d40d99a885d163c859a462c7bc30f9755eaf');
  assert.equal(bobseApproval.baseCommit, '4a832287f291086f600cf7411343ae5554cbf344');
  assert.equal(scanner612Approval.baseCommit, '233e2b33bdb1b1d3538094b5d3a7894ef673f996');
  assert.deepEqual(Object.keys(scanner612Approval.approvedFiles), ['supabase/functions/scan-identify/index.ts']);
  assert.equal(b42Approval.baseCommit, 'e58125a2002efc0d494c329c0a766486b847666f');
  assert.deepEqual(Object.keys(b42Approval.approvedFiles), ['supabase/functions/scan-identify/index.ts']);
  assert.equal(secondPassApproval.baseCommit, 'ff2db9b6b85dc3b6473631b5a1a5441e25c0a4e1');
  assert.deepEqual(Object.keys(secondPassApproval.approvedFiles), ['supabase/functions/scan-identify/index.ts']);
  assert.equal(depPinApproval.baseCommit, '640d0cd0acfaff3f251037f8f137b58c05c36c22');
  assert.deepEqual(Object.keys(depPinApproval.approvedFiles), ['supabase/functions/scan-identify/index.ts']);
  assert.equal(contextualV2Approval.baseCommit, 'bf55909036dbff585bbdb4a798b25d5f82c7f7b2');
  assert.deepEqual(Object.keys(contextualV2Approval.approvedFiles), ['supabase/functions/scan-identify/index.ts']);
  assert.equal(cxApproval.baseCommit, '88d831b92c461daddb434820137848f6f37d6886');
  assert.deepEqual(Object.keys(cxApproval.approvedFiles).sort(), allowed.sort());
  assert.equal(cxApproval.approvedFiles['supabase/functions/scan-identify/index.ts'].priorSha256,
    contextualV2Approval.approvedFiles['supabase/functions/scan-identify/index.ts'].approvedSha256,
    'customer-experience must chain from the contextual-intelligence-v2 snapshot');
  assert.equal(cxApproval.approvedFiles['supabase/functions/scan-identify/scanCommerceRouter.ts'].priorSha256,
    bobseApproval.approvedFiles['supabase/functions/scan-identify/scanCommerceRouter.ts'].bobseSha256,
    'customer-experience must chain from the BOBSE router snapshot');
  for (const record of Object.values(cxApproval.approvedFiles)) assert.ok(record.reason.length > 40);
  assert.equal(recoveryApproval.baseCommit, '50f0489526010e38ddb023dfdbbe92fcfa873459');
  assert.deepEqual(Object.keys(recoveryApproval.approvedFiles), ['supabase/functions/scan-identify/index.ts']);
  assert.equal(recoveryApproval.approvedFiles['supabase/functions/scan-identify/index.ts'].priorSha256,
    cxApproval.approvedFiles['supabase/functions/scan-identify/index.ts'].approvedSha256,
    'recognition-recovery must chain from the customer-experience snapshot');
  for (const record of Object.values(recoveryApproval.approvedFiles)) assert.ok(record.reason.length > 40);
  assert.equal(namesApproval.baseCommit, 'e531cc3ac336d0a53f250e0c6eba5268f07ff337');
  assert.deepEqual(Object.keys(namesApproval.approvedFiles), [
    'supabase/functions/scan-identify/index.ts',
    'supabase/functions/scan-identify/scanCommerceRouter.ts',
  ]);
  assert.equal(namesApproval.approvedFiles['supabase/functions/scan-identify/index.ts'].priorSha256,
    recoveryApproval.approvedFiles['supabase/functions/scan-identify/index.ts'].approvedSha256,
    'garment-names must chain from the recognition-recovery snapshot');
  assert.equal(namesApproval.approvedFiles['supabase/functions/scan-identify/scanCommerceRouter.ts'].priorSha256,
    cxApproval.approvedFiles['supabase/functions/scan-identify/scanCommerceRouter.ts'].approvedSha256,
    'garment-names must chain from the customer-experience router snapshot');
  for (const record of Object.values(namesApproval.approvedFiles)) assert.ok(record.reason.length > 40);
  assert.equal(rankingApproval.baseCommit, '9fdf4e2c01cb883b02cb70d9b5502218dab57adc');
  assert.deepEqual(Object.keys(rankingApproval.approvedFiles), ['supabase/functions/scan-identify/qualityTuneCommerce.ts']);
  assert.deepEqual(Object.keys(bobseApproval.approvedFiles).sort(), [
    'supabase/functions/scan-identify/index.ts',
    'supabase/functions/scan-identify/scanCommerceRouter.ts',
    'supabase/functions/scan-identify/shoppingProvider.ts',
  ].sort());
  for (const [file, historicalHash] of Object.entries(baseline.files)) {
    const live = read(file);
    const source = restoreCx(file, restoreRecovery(file, restoreNames(file, live)));
    const entry = vriApproval.approvedFiles[file];
    const expansion = bobseApproval.approvedFiles[file];
    if (entry) {
      assert.equal(entry.historicalSha256, historicalHash, 'historical baseline must remain immutable: ' + file);
    }
    const scanner612 = scanner612Approval.approvedFiles[file];
    if (expansion) {
      assert.equal(expansion.priorSha256, entry?.vri03Sha256 ?? historicalHash, 'prior approved primary snapshot must remain pinned: ' + file);
      if (scanner612) {
        const b42 = b42Approval.approvedFiles[file];
        let pre612 = source;
        if (b42) {
          assert.equal(b42.priorSha256, scanner612.approvedSha256, 'B42 must chain from the #612 snapshot: ' + file);
          const secondPass = secondPassApproval.approvedFiles[file];
          let preSecondPass = source;
          if (secondPass) {
            assert.equal(secondPass.priorSha256, b42.approvedSha256, 'second pass must chain from the B42 snapshot: ' + file);
            const depPin = depPinApproval.approvedFiles[file];
            let preDepPin = source;
            if (depPin) {
              assert.equal(depPin.priorSha256, secondPass.approvedSha256, 'dependency pin must chain from the second-pass snapshot: ' + file);
              const contextualV2 = contextualV2Approval.approvedFiles[file];
              let preContextualV2 = source;
              if (contextualV2) {
                assert.equal(contextualV2.priorSha256, depPin.approvedSha256, 'contextual-intelligence-v2 must chain from the dependency-pin snapshot: ' + file);
                preContextualV2 = restoreContextualV2(file, source, contextualV2.approvedSha256);
                assert.ok(contextualV2.reason.length > 40);
              }
              preDepPin = restoreDepPin(file, preContextualV2, depPin.approvedSha256);
              assert.ok(depPin.reason.length > 40);
            }
            preSecondPass = restoreSecondPass(file, preDepPin, secondPass.approvedSha256);
            assert.ok(secondPass.reason.length > 40);
          }
          pre612 = restoreScanner612(file, preSecondPass, b42.approvedSha256);
          assert.ok(b42.reason.length > 40);
        }
        assert.equal(scanner612.priorSha256, expansion.bobseSha256, '#612 must chain from the BOBSE snapshot: ' + file);
        assert.equal(digest(pre612), scanner612.approvedSha256, 'unapproved #612 Scanner source drift: ' + file);
        assert.equal(digest(stripScanner612(file, pre612)), expansion.bobseSha256, '#612 record hides additional edits: ' + file);
        assert.ok(scanner612.reason.length > 40);
      } else {
        assert.equal(digest(source), expansion.bobseSha256, 'unapproved ordinary-source integration drift: ' + file);
      }
      assert.ok(expansion.reason.length > 40);
    } else if (entry) {
      assert.equal(digest(source), entry.vri03Sha256, 'unapproved VRI-03 scanner source drift: ' + file);
    } else if (rankingApproval.approvedFiles[file]) {
      const ranking = rankingApproval.approvedFiles[file];
      assert.equal(ranking.priorSha256, historicalHash, 'identity ranking must chain from the pinned baseline: ' + file);
      restoreIdentityRanking(file, source, ranking.approvedSha256, historicalHash);
      assert.ok(ranking.reason.length > 40);
    } else {
      assert.equal(digest(source), historicalHash, file);
    }
    assert.equal(live.includes('black-owned-discovery'), false, 'secondary discovery directly integrated into primary: ' + file);
  }
});

test('B42 identity-ranking restoration rejects unlisted and duplicated changes', () => {
  const file = 'supabase/functions/scan-identify/qualityTuneCommerce.ts';
  const source = read(file);
  const approval = rankingApproval.approvedFiles[file];
  const historical = baseline.files[file];
  assert.equal(digest(restoreIdentityRanking(file, source, approval.approvedSha256, historical)), historical);
  const changed = source + '\n// unexpected relevance edit\n';
  assert.throws(() => restoreIdentityRanking(file, changed, approval.approvedSha256, historical), /unapproved identity-ranking Scanner source drift/);
  assert.throws(() => restoreIdentityRanking(file, changed, digest(changed), historical), /identity-ranking record hides additional edits/);
  const duplicate = source + approval.edits[0].to;
  assert.throws(() => restoreIdentityRanking(file, duplicate, digest(duplicate), historical), /identity-ranking edit must occur exactly once/);
  // The record may not touch a file that another approval chain owns.
  for (const owned of [vriApproval, bobseApproval, scanner612Approval, b42Approval]) {
    assert.equal(Object.keys(owned.approvedFiles).includes(file), false);
  }
});

test('B42 source restoration rejects unlisted and duplicated changes', () => {
  const file = 'supabase/functions/scan-identify/index.ts';
  const source = stripSecondPass(file, stripDepPin(file, stripContextualV2(file, restoreCx(file, restoreRecovery(file, restoreNames(file, read(file)))))));
  const approval = b42Approval.approvedFiles[file];
  const changed = source + '\n// unexpected Scanner entrypoint edit\n';
  assert.throws(() => restoreScanner612(file, changed, approval.approvedSha256), /unapproved B42 Scanner source drift/);
  assert.throws(() => restoreScanner612(file, changed, digest(changed)), /B42 record hides additional edits/);
  const duplicate = source + approval.edits[0].to;
  assert.throws(() => restoreScanner612(file, duplicate, digest(duplicate)), /B42 edit must occur exactly once/);
});

test('secondary source has no model or scan-image integration and sponsorship has no organic callers',()=>{
  const dir=path.join(root,'supabase/functions/black-owned-discovery');
  for(const file of fs.readdirSync(dir).filter(f=>f.endsWith('.ts')&&!f.endsWith('.test.ts'))){
    const source=fs.readFileSync(path.join(dir,file),'utf8');
    assert.doesNotMatch(source,/from\s+['"][^'"]*(?:gemini|genai|paidProvider|safeRemoteMedia)/i,file);
    if(file==='engine.ts')assert.equal(source.includes("from './sponsorshipPolicy"),false,file);
  }
});


test('consent promotion stays byte-pinned with explicitly approved VRI-03 additions', () => {
  const source = read('supabase/functions/scan-identify/index.ts');
  const stripped = source
    .replace("import { requireGeminiConsent } from '../_shared/geminiConsent.ts';\n", '')
    .replace('  const consentGate = await requireGeminiConsent(userId);\n  if (consentGate) return consentGate;\n\n', '');
  assert.notEqual(stripped, source, 'the actor consent prerequisite must still exist');
  assert.equal(cxApproval.consentPromotion.priorConsentStrippedSha256, contextualV2Approval.consentPromotion.approvedConsentStrippedSha256);
  assert.equal(recoveryApproval.consentPromotion.priorConsentStrippedSha256, cxApproval.consentPromotion.approvedConsentStrippedSha256);
  assert.equal(namesApproval.consentPromotion.priorConsentStrippedSha256, recoveryApproval.consentPromotion.approvedConsentStrippedSha256);
  assert.equal(digest(stripped), namesApproval.consentPromotion.approvedConsentStrippedSha256);
  const preNames = stripNames('supabase/functions/scan-identify/index.ts', stripped);
  assert.equal(digest(preNames), recoveryApproval.consentPromotion.approvedConsentStrippedSha256);
  const preRecovery = stripRecovery('supabase/functions/scan-identify/index.ts', preNames);
  assert.equal(digest(preRecovery), cxApproval.consentPromotion.approvedConsentStrippedSha256);
  const original = stripCx('supabase/functions/scan-identify/index.ts', preRecovery);
  assert.equal(
    vriApproval.consentPromotion.historicalPriorEntrypointSha256,
    baseline.consentAuthorityPromotion.priorScanEntrypointDigest,
    'historical consent snapshot must remain immutable',
  );
  assert.equal(bobseApproval.consentPromotion.priorConsentStrippedSha256, vriApproval.consentPromotion.vri03ConsentStrippedSha256);
  assert.equal(scanner612Approval.consentPromotion.priorConsentStrippedSha256, bobseApproval.consentPromotion.bobseConsentStrippedSha256);
  assert.equal(b42Approval.consentPromotion.priorConsentStrippedSha256, scanner612Approval.consentPromotion.approvedConsentStrippedSha256);
  assert.equal(secondPassApproval.consentPromotion.priorConsentStrippedSha256, b42Approval.consentPromotion.approvedConsentStrippedSha256);
  assert.equal(depPinApproval.consentPromotion.priorConsentStrippedSha256, secondPassApproval.consentPromotion.approvedConsentStrippedSha256);
  assert.equal(contextualV2Approval.consentPromotion.priorConsentStrippedSha256, depPinApproval.consentPromotion.approvedConsentStrippedSha256);
  assert.equal(digest(original), contextualV2Approval.consentPromotion.approvedConsentStrippedSha256);
  const preContextualV2 = stripContextualV2('supabase/functions/scan-identify/index.ts', original);
  assert.equal(digest(preContextualV2), depPinApproval.consentPromotion.approvedConsentStrippedSha256,
    'the dependency-pin consent snapshot must remain reproducible after reversing contextual-intelligence-v2');
  const preDepPin = stripDepPin('supabase/functions/scan-identify/index.ts', preContextualV2);
  assert.equal(digest(preDepPin), secondPassApproval.consentPromotion.approvedConsentStrippedSha256,
    'the second-pass consent snapshot must remain reproducible after reversing the dependency pin');
  const preSecondPass = stripSecondPass('supabase/functions/scan-identify/index.ts', preDepPin);
  assert.equal(digest(preSecondPass), b42Approval.consentPromotion.approvedConsentStrippedSha256,
    'the B42 consent snapshot must remain reproducible after reversing the second-pass record');
  const pre612 = stripB42('supabase/functions/scan-identify/index.ts', preSecondPass);
  assert.equal(digest(pre612), scanner612Approval.consentPromotion.approvedConsentStrippedSha256,
    'the #612 consent snapshot must remain reproducible after reversing B42');
  assert.equal(
    digest(stripScanner612('supabase/functions/scan-identify/index.ts', pre612)),
    bobseApproval.consentPromotion.bobseConsentStrippedSha256,
    'the BOBSE consent snapshot must remain reproducible after reversing #612',
  );

  // These controls supplement, rather than substitute for, the VRI-03 flag-OFF
  // equivalence, no-fabrication and merchant-eligibility runtime tests.
  const flags = read('supabase/functions/_shared/vri03/scanImprovementsFlag.ts');
  assert.match(source, /const vri03 = resolveVri03Flags\(/);
  assert.match(source, /cohortKey: auth\.isAuthenticated && !auth\.isAnonymous \? userId : null/);
  assert.match(flags, /const inCohort = masterEnabled && cohortBucket !== null && cohortBucket < cohortPercent/);
  assert.match(flags, /subFlags\[sub\] = inCohort && strictTrue\(envGet\(VRI03_SUB_FLAG_ENV\[sub\]\)\)/);
  assert.equal(source.includes("from '../_shared/vri03/scanImprovementsFlag.ts'"), true);
});

test('B42 second-pass shadow restoration rejects unlisted and duplicated changes', () => {
  const file = 'supabase/functions/scan-identify/index.ts';
  // The second-pass record is exercised on the bytes it approved: the live
  // source minus the (separately proven) dependency-pin record.
  const preV2 = restoreContextualV2(file, restoreCx(file, restoreRecovery(file, restoreNames(file, read(file)))), contextualV2Approval.approvedFiles[file].approvedSha256);
  const source = restoreDepPin(file, preV2, depPinApproval.approvedFiles[file].approvedSha256);
  const approval = secondPassApproval.approvedFiles[file];
  assert.equal(digest(restoreSecondPass(file, source, approval.approvedSha256)), b42Approval.approvedFiles[file].approvedSha256);
  const changed = source + '\n// unexpected Scanner entrypoint edit\n';
  assert.throws(() => restoreSecondPass(file, changed, approval.approvedSha256), /unapproved second-pass Scanner source drift/);
  assert.throws(() => restoreSecondPass(file, changed, digest(changed)), /second-pass record hides additional edits/);
  const duplicate = source + approval.edits[1].to;
  assert.throws(() => restoreSecondPass(file, duplicate, digest(duplicate)), /second-pass edit must occur exactly once/);
  // The shadow record may only touch the Scanner entrypoint, and only additively.
  for (const edit of approval.edits) assert.ok(edit.to.startsWith(edit.from.split('\n')[0]));
  assert.doesNotMatch(approval.edits.map((e) => e.to).join('\n'), /callGemini|fetch\(|await /);
});

test('Build 42 dependency-pin restoration rejects unlisted and duplicated changes; it changes only the supabase-js specifier', () => {
  const file = 'supabase/functions/scan-identify/index.ts';
  const source = restoreContextualV2(file, restoreCx(file, restoreRecovery(file, restoreNames(file, read(file)))), contextualV2Approval.approvedFiles[file].approvedSha256);
  const approval = depPinApproval.approvedFiles[file];
  assert.equal(digest(restoreDepPin(file, source, approval.approvedSha256)), secondPassApproval.approvedFiles[file].approvedSha256);
  const changed = source + '\n// unexpected Scanner entrypoint edit\n';
  assert.throws(() => restoreDepPin(file, changed, approval.approvedSha256), /unapproved dependency-pin Scanner source drift/);
  assert.throws(() => restoreDepPin(file, changed, digest(changed)), /dependency-pin record hides additional edits/);
  const duplicate = source + approval.edits[0].to;
  assert.throws(() => restoreDepPin(file, duplicate, digest(duplicate)), /dependency-pin edit must occur exactly once/);
  assert.deepEqual(approval.edits, [{
    from: "import { createClient } from 'npm:@supabase/supabase-js@2';",
    to: "import { createClient } from 'npm:@supabase/supabase-js@2.105.4';",
  }]);
});

test('Scanner Contextual Intelligence V2 restoration rejects unlisted and duplicated changes; edits are flag-gated insertions', () => {
  const file = 'supabase/functions/scan-identify/index.ts';
  const source = restoreCx(file, restoreRecovery(file, restoreNames(file, read(file))));
  const approval = contextualV2Approval.approvedFiles[file];
  assert.equal(digest(restoreContextualV2(file, source, approval.approvedSha256)), depPinApproval.approvedFiles[file].approvedSha256);
  const changed = source + '\n// unexpected Scanner entrypoint edit\n';
  assert.throws(() => restoreContextualV2(file, changed, approval.approvedSha256), /unapproved contextual-intelligence-v2 Scanner source drift/);
  assert.throws(() => restoreContextualV2(file, changed, digest(changed)), /contextual-intelligence-v2 record hides additional edits/);
  const duplicate = source + approval.edits[0].to;
  assert.throws(() => restoreContextualV2(file, duplicate, digest(duplicate)), /contextual-intelligence-v2 edit must occur exactly once/);
  // Pure insertions: every edit keeps its anchor and only adds lines.
  for (const edit of approval.edits) assert.ok(edit.to.startsWith(edit.from));
  const added = approval.edits.map((e) => e.to.slice(e.from.length)).join('\n');
  assert.doesNotMatch(added, /callGemini|fetch\(|createClient\(|getFastCommerceResults\(/);
});

test('Build 42 customer-experience restoration rejects unlisted and duplicated changes and touches no protected control', () => {
  for (const [file, approval] of Object.entries(cxApproval.approvedFiles)) {
    const source = restoreRecovery(file, restoreNames(file, read(file)));
    assert.equal(digest(restoreCx(file, source)), approval.priorSha256);
    const changed = source + '\n// unexpected Scanner edit\n';
    assert.throws(() => restoreCx(file, changed), /unapproved customer-experience Scanner source drift/);
    assert.throws(() => restoreCx(file, changed, digest(changed)), /customer-experience record hides additional edits/);
    const duplicate = source + approval.edits.find((edit) => edit.to.length > 20).to;
    assert.throws(() => restoreCx(file, duplicate, digest(duplicate)), /customer-experience edit must occur exactly once/);
    const added = approval.edits.map((edit) => edit.to).join('\n');
    assert.doesNotMatch(added, /consent|quota|entitlement|auth\.|createClient|score|rank/i, file);
  }
});

test('Build 42 recognition-recovery restoration rejects unlisted and duplicated changes and touches no protected control', () => {
  for (const [file, approval] of Object.entries(recoveryApproval.approvedFiles)) {
    const source = restoreNames(file, read(file));
    assert.equal(digest(restoreRecovery(file, source)), approval.priorSha256);
    const changed = source + '\n// unexpected Scanner edit\n';
    assert.throws(() => restoreRecovery(file, changed), /unapproved recognition-recovery Scanner source drift/);
    assert.throws(() => restoreRecovery(file, changed, digest(changed)), /recognition-recovery record hides additional edits/);
    const duplicate = source + approval.edits.find((edit) => edit.to.length > 20).to;
    assert.throws(() => restoreRecovery(file, duplicate, digest(duplicate)), /recognition-recovery edit must occur exactly once/);
    const added = approval.edits.map((edit) => edit.to).join('\n');
    assert.doesNotMatch(added, /consent|quota|entitlement|auth\.|createClient|score|rank/i, file);
    // One provider call site, inside the existing two-attempt loop.
    assert.equal(added.split('fetch(').length - 1, 1);
  }
});

test('Build 42 garment-names restoration rejects unlisted and duplicated changes and touches no protected control', () => {
  for (const [file, approval] of Object.entries(namesApproval.approvedFiles)) {
    const source = read(file);
    assert.equal(digest(restoreNames(file, source)), approval.priorSha256);
    const changed = source + '\n// unexpected Scanner edit\n';
    assert.throws(() => restoreNames(file, changed), /unapproved garment-names Scanner source drift/);
    assert.throws(() => restoreNames(file, changed, digest(changed)), /garment-names record hides additional edits/);
    const duplicate = source + approval.edits.find((edit) => edit.to.length > 20).to;
    assert.throws(() => restoreNames(file, duplicate, digest(duplicate)), /garment-names edit must occur exactly once/);
    const added = approval.edits.map((edit) => edit.to).join('\n');
    assert.doesNotMatch(added, /consent|quota|entitlement|auth\.|createClient|fetch\(|score|rank/i, file);
  }
});
