'use strict';

/**
 * Edge Function deployment-bundle dependency verification (Build 42, DEP-R1).
 *
 * WHY THIS EXISTS. `config/deno-backend.lock` freezes the dependency graph the
 * governed test suite certifies. The deploy bundler does not read that lock:
 * `supabase functions deploy` (CLI 2.109.1) builds each function with
 * `edge-runtime bundle` in Docker and resolves npm ranges from the registry
 * at bundle time. The exact `npm:@supabase/supabase-js@2.105.4` specifier
 * fixes the SDK and its five sub-packages. Its transitive ranges
 * (`@supabase/phoenix ^0.4.2`, `iceberg-js ^0.8.1`) can still move on a
 * redeploy without any source change.
 *
 * This module judges the ACTUAL bundle, not the source declarations or the
 * lock alone. An eszip carries the npm resolution snapshot the bundler used,
 * every bundled npm file (edge-runtime's virtual file system), and the raw
 * bytes of every local and remote module. The checks below compare that
 * evidence with three governed authorities:
 *
 *   - config/deno-backend.lock (versions, edges and remote-module hashes),
 *   - config/edge-function-manifest.json plus the candidate tree (which
 *     function this is, and which source bytes it was built from),
 *   - config/edge-bundle-dependency-certification.json (the certified bundle
 *     graph for each function and the content digests of the bundled npm files).
 *
 * Every check fails closed. Missing evidence, an unknown version, an
 * unparseable bundle or a format this parser does not recognise is a failure,
 * never a skip.
 *
 * Pure: no Docker, no git, no network. The CLI in
 * scripts/verify-edge-bundle-dependencies.js does the I/O.
 */

const crypto = require('node:crypto');
const zlib = require('node:zlib');

const SUPPORTED_MAGIC = new Set(['ESZIP2.3']);
const CHECKSUM_NONE = 0;
const CHECKSUM_SHA256 = 1;
const VFS_PREFIX = 'vfs://';
// Local modules are stored relative to a base directory the bundler picks from
// the module set: a function that imports `../_shared/` is stored as
// `functions/<fn>/...`, one that does not as `<fn>/...`. A local specifier is
// therefore any plain relative path; its repository path is resolved from the
// entrypoint (see resolveLocalRoot), never assumed.
const RELATIVE_PATH = /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/;
const isRelativeModulePath = (specifier) => typeof specifier === 'string'
  && RELATIVE_PATH.test(specifier)
  && !specifier.split('/').some((segment) => segment === '.' || segment === '..');
const METADATA_KEY = '---EDGE-RUNTIME-METADATA---';
const VERSION_KEY = '---SUPABASE-ESZIP-VERSION-ESZIP---';
const SUPPORTED_RUNTIME_ESZIP_VERSIONS = new Set(['2.0']);
const ENTRY_KIND = { 0: 'module', 1: 'redirect', 2: 'npm' };

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

/*
 * B42-GATE-01. `supabase functions deploy` (CLI 2.109.1) does not upload the
 * eszip itself: it uploads `EZBR` followed by brotli(quality 6, window 22) of
 * the eszip (content type application/vnd.denoland.eszip, observed against a
 * local stand-in API), and the platform reports sha256 of that uploaded body
 * as the function's `ezbr_sha256`. Deriving the same digest from the bundle
 * this gate certified binds the platform-reported artifact to the certified
 * bytes, npm content included, which the source-only download cannot do.
 *
 * Bundles of npm-bearing functions are reproducible on one Docker host but
 * not across hosts, so the digest is only meaningful when derived on the
 * runner that deploys. A brotli encoder change would make it differ too; the
 * consumer fails closed in either case.
 */
const EZBR_MAGIC = Buffer.from('EZBR', 'latin1');
const EZBR_BROTLI_PARAMS = Object.freeze({
  [zlib.constants.BROTLI_PARAM_QUALITY]: 6,
  [zlib.constants.BROTLI_PARAM_LGWIN]: 22,
});

function ezbrBody(eszipBytes) {
  if (!Buffer.isBuffer(eszipBytes) || eszipBytes.length === 0) throw new TypeError('eszip bytes are required');
  return Buffer.concat([EZBR_MAGIC, zlib.brotliCompressSync(eszipBytes, { params: EZBR_BROTLI_PARAMS })]);
}

/** The `ezbr_sha256` the platform reports for an upload of exactly these eszip bytes. */
function ezbrSha256(eszipBytes) {
  return sha256(ezbrBody(eszipBytes));
}

/**
 * The certified artifact digest for one function, read from a gate report.
 * Throws unless the whole report passed and names exactly one passing bundle
 * for that function with a well-formed digest.
 */
function assertDeployReport(report, sha, invocation) {
  if (!/^[a-f0-9]{40}$/.test(sha || '') || report?.candidate?.ok !== true || report.candidate.sha !== sha) {
    throw new Error('Bundle gate candidate differs from the deploying checkout');
  }
  if (!/^[a-f0-9]{64}$/.test(invocation || '') || report.invocation !== invocation) {
    throw new Error('Bundle gate report is not from this deployment invocation');
  }
}

function expectedEzbrFromReport(report, functionName) {
  if (!report || report.tool !== 'verify-edge-bundle-dependencies') throw new Error('not a bundle gate report');
  if (report.verdict !== 'PASS') throw new Error(`bundle gate verdict is ${JSON.stringify(report.verdict)}, not PASS`);
  const results = Array.isArray(report.results) ? report.results : [];
  if (!results.length || results.some((r) => !r || r.ok !== true)) throw new Error('bundle gate report has a failing result');
  const matches = results.filter((r) => r.functionName === functionName);
  if (matches.length !== 1) throw new Error(`bundle gate report has ${matches.length} results for ${functionName}`);
  const digest = matches[0].facts && matches[0].facts.expectedEzbrSha256;
  if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) throw new Error(`bundle gate report has no artifact digest for ${functionName}`);
  return digest;
}

/**
 * The bundler stores EMITTED JavaScript for TypeScript modules and keeps the
 * original input in the module's source map (`sourcesContent`). The original
 * input is what the candidate tree, the manifest and the lock hash, so it is
 * the identity compared. A module with no source map (plain JS, JSON) is
 * compared on its stored bytes. A map that names a different source, or has
 * no content, fails closed: there is then no evidence of the input.
 */
function moduleInputDigest(mod) {
  if (!mod.sourceMap || mod.sourceMap.length === 0) return { digest: sha256(mod.source), basis: 'stored-bytes' };
  let map;
  try { map = JSON.parse(mod.sourceMap.toString('utf8')); } catch {
    return { digest: null, basis: 'unreadable-source-map' };
  }
  const sources = Array.isArray(map.sources) ? map.sources : [];
  const contents = Array.isArray(map.sourcesContent) ? map.sourcesContent : [];
  if (sources.length !== 1 || contents.length !== 1 || typeof contents[0] !== 'string') {
    return { digest: null, basis: 'source-map-without-single-input' };
  }
  if (sources[0] !== mod.specifier) return { digest: null, basis: `source-map-names-${sources[0]}` };
  return { digest: sha256(Buffer.from(contents[0], 'utf8')), basis: 'source-map-input' };
}

class BundleFormatError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.code = code;
  }
}

function createReader(buffer) {
  let offset = 0;
  const need = (n, what) => {
    if (!Number.isInteger(n) || n < 0 || offset + n > buffer.length) {
      throw new BundleFormatError('TRUNCATED', `need ${n} bytes for ${what} at offset ${offset} of ${buffer.length}`);
    }
  };
  return {
    get offset() { return offset; },
    u8(what) { need(1, what); const v = buffer[offset]; offset += 1; return v; },
    u32(what) { need(4, what); const v = buffer.readUInt32BE(offset); offset += 4; return v; },
    bytes(n, what) { need(n, what); const v = buffer.subarray(offset, offset + n); offset += n; return v; },
    string(what) { const n = this.u32(`${what} length`); return this.bytes(n, what).toString('utf8'); },
  };
}

function readChecksum(reader, checksum, data, what) {
  if (checksum.size === 0) return;
  const stored = reader.bytes(checksum.size, `${what} checksum`);
  if (checksum.type === CHECKSUM_SHA256) {
    const actual = crypto.createHash('sha256').update(data).digest();
    if (!actual.subarray(0, checksum.size).equals(stored)) {
      throw new BundleFormatError('CHECKSUM_MISMATCH', `${what} checksum does not match its content`);
    }
  }
}

/**
 * Parses an edge-runtime eszip (format ESZIP2.3). Throws BundleFormatError on
 * anything it cannot account for byte for byte, including trailing bytes.
 */
function parseEszip(buffer) {
  if (!Buffer.isBuffer(buffer)) throw new BundleFormatError('NOT_A_BUFFER', 'bundle bytes are required');
  const reader = createReader(buffer);
  const magic = reader.bytes(8, 'magic').toString('latin1');
  if (!SUPPORTED_MAGIC.has(magic)) {
    throw new BundleFormatError('UNSUPPORTED_FORMAT', `unsupported eszip magic ${JSON.stringify(magic)}`);
  }

  const optionsLength = reader.u32('options length');
  const options = reader.bytes(optionsLength, 'options');
  if (optionsLength % 2 !== 0) throw new BundleFormatError('MALFORMED_OPTIONS', 'options are (tag, value) byte pairs');
  const checksum = { type: CHECKSUM_NONE, size: 0 };
  let sizeDeclared = false;
  for (let i = 0; i < options.length; i += 2) {
    const [tag, value] = [options[i], options[i + 1]];
    if (tag === 0) checksum.type = value;
    else if (tag === 1) { checksum.size = value; sizeDeclared = true; } else {
      throw new BundleFormatError('UNSUPPORTED_OPTION', `unknown eszip option tag ${tag}`);
    }
  }
  if (checksum.type !== CHECKSUM_NONE && checksum.type !== CHECKSUM_SHA256) {
    throw new BundleFormatError('UNSUPPORTED_CHECKSUM', `checksum type ${checksum.type} is not verifiable here`);
  }
  if (checksum.type === CHECKSUM_SHA256 && !sizeDeclared) checksum.size = 32;
  if (checksum.type === CHECKSUM_NONE && checksum.size !== 0) {
    throw new BundleFormatError('MALFORMED_OPTIONS', 'a checksum size was declared without a checksum type');
  }
  readChecksum(reader, checksum, options, 'options');

  const modulesLength = reader.u32('modules header length');
  const modulesStart = reader.offset;
  const modulesEnd = modulesStart + modulesLength;
  const modules = [];
  while (reader.offset < modulesEnd) {
    const specifier = reader.string('module specifier');
    const kindByte = reader.u8('entry kind');
    const kind = ENTRY_KIND[kindByte];
    if (!kind) throw new BundleFormatError('UNKNOWN_ENTRY_KIND', `entry kind ${kindByte} for ${specifier}`);
    if (kind === 'module') {
      modules.push({
        specifier,
        kind,
        sourceOffset: reader.u32('source offset'),
        sourceLength: reader.u32('source length'),
        mapOffset: reader.u32('source map offset'),
        mapLength: reader.u32('source map length'),
        moduleKind: reader.u8('module kind'),
      });
    } else if (kind === 'redirect') {
      modules.push({ specifier, kind, target: reader.string('redirect target') });
    } else {
      modules.push({ specifier, kind, packageIndex: reader.u32('npm package index') });
    }
  }
  if (reader.offset !== modulesEnd) throw new BundleFormatError('MALFORMED_MODULES', 'module header overran its length');
  readChecksum(reader, checksum, buffer.subarray(modulesStart, modulesEnd), 'modules header');

  const npmLength = reader.u32('npm snapshot length');
  const npmStart = reader.offset;
  const npmEnd = npmStart + npmLength;
  const rawPackages = [];
  while (reader.offset < npmEnd) {
    const id = reader.string('npm package id');
    const count = reader.u32('npm dependency count');
    const dependencies = [];
    for (let i = 0; i < count; i += 1) {
      dependencies.push({ key: reader.string('npm dependency key'), index: reader.u32('npm dependency index') });
    }
    rawPackages.push({ id, dependencies });
  }
  if (reader.offset !== npmEnd) throw new BundleFormatError('MALFORMED_NPM_SNAPSHOT', 'npm snapshot overran its length');
  if (npmLength > 0) readChecksum(reader, checksum, buffer.subarray(npmStart, npmEnd), 'npm snapshot');

  const packages = rawPackages.map((pkg) => {
    const parsed = parsePackageId(pkg.id);
    if (!parsed) throw new BundleFormatError('MALFORMED_NPM_SNAPSHOT', `unparseable npm package id ${JSON.stringify(pkg.id)}`);
    return {
      id: pkg.id,
      name: parsed.name,
      version: parsed.version,
      dependencies: pkg.dependencies.map((dep) => {
        const target = rawPackages[dep.index];
        if (!target) throw new BundleFormatError('MALFORMED_NPM_SNAPSHOT', `${pkg.id} depends on missing package #${dep.index}`);
        return { key: dep.key, id: target.id };
      }),
    };
  });
  for (const mod of modules) {
    if (mod.kind === 'npm') {
      const target = rawPackages[mod.packageIndex];
      if (!target) throw new BundleFormatError('MALFORMED_NPM_SNAPSHOT', `${mod.specifier} points at missing package #${mod.packageIndex}`);
      mod.packageId = target.id;
    }
  }

  const sourcesLength = reader.u32('sources length');
  const sourcesStart = reader.offset;
  reader.bytes(sourcesLength, 'sources');
  const mapsLength = reader.u32('source maps length');
  const mapsStart = reader.offset;
  reader.bytes(mapsLength, 'source maps');
  if (reader.offset !== buffer.length) {
    throw new BundleFormatError('TRAILING_BYTES', `${buffer.length - reader.offset} unexplained bytes after the source maps`);
  }

  for (const mod of modules) {
    if (mod.kind !== 'module') continue;
    const end = mod.sourceOffset + mod.sourceLength;
    if (end > sourcesLength) throw new BundleFormatError('MALFORMED_SOURCES', `${mod.specifier} source lies outside the sources section`);
    mod.source = buffer.subarray(sourcesStart + mod.sourceOffset, sourcesStart + end);
    const mapEnd = mod.mapOffset + mod.mapLength;
    if (mapEnd > mapsLength) throw new BundleFormatError('MALFORMED_SOURCES', `${mod.specifier} source map lies outside the source maps section`);
    mod.sourceMap = buffer.subarray(mapsStart + mod.mapOffset, mapsStart + mapEnd);
    if (checksum.size > 0 && mod.sourceLength > 0) {
      const stored = buffer.subarray(sourcesStart + end, sourcesStart + end + checksum.size);
      const actual = crypto.createHash('sha256').update(mod.source).digest().subarray(0, checksum.size);
      if (stored.length !== checksum.size || !actual.equals(stored)) {
        throw new BundleFormatError('CHECKSUM_MISMATCH', `${mod.specifier} source checksum does not match`);
      }
    }
  }

  return { magic, checksum, modules, packages, byteLength: buffer.length, sha256: sha256(buffer) };
}

function parsePackageId(id) {
  // name@version, optionally followed by Deno's peer-dependency suffix
  // (`pg-pool@3.14.0_pg@8.23.1`). Scoped names start with '@'.
  const match = /^(@[^/@]+\/[^@]+|[^@][^@]*)@([0-9][^_]*)(?:_.+)?$/.exec(id);
  return match ? { name: match[1], version: match[2] } : null;
}

/**
 * Reduces a parsed bundle to the evidence the gate judges.
 */
function summarizeBundle(parsed) {
  const local = {};
  const remote = {};
  const npmRoots = [];
  const vfs = [];
  const unknown = [];
  let metadata = null;
  let runtimeEszipVersion = null;
  const npmRequirements = [];
  const unreadableInputs = [];
  for (const mod of parsed.modules) {
    if (mod.kind === 'redirect') {
      if (mod.specifier.startsWith('npm:') && mod.target.startsWith('npm:/')) {
        npmRequirements.push(mod.specifier);
        continue;
      }
      if (/^https:\/\//.test(mod.specifier) && /^https:\/\//.test(mod.target)) continue;
      unknown.push(`redirect ${mod.specifier} -> ${mod.target}`);
    } else if (mod.kind === 'npm') {
      npmRoots.push({ specifier: mod.specifier, packageId: mod.packageId });
    } else if (mod.specifier === METADATA_KEY) {
      metadata = mod.source;
    } else if (mod.specifier === VERSION_KEY) {
      runtimeEszipVersion = mod.source.toString('utf8');
    } else if (mod.specifier.startsWith(VFS_PREFIX)) {
      vfs.push(mod);
    } else if (isRelativeModulePath(mod.specifier)) {
      const input = moduleInputDigest(mod);
      local[mod.specifier] = input.digest;
      if (!input.digest) unreadableInputs.push(`${mod.specifier} (${input.basis})`);
    } else if (/^https:\/\//.test(mod.specifier)) {
      const input = moduleInputDigest(mod);
      remote[mod.specifier] = input.digest;
      if (!input.digest) unreadableInputs.push(`${mod.specifier} (${input.basis})`);
    } else if (/^npm:\//.test(mod.specifier)) {
      // A resolved npm module path; its bytes are covered by the VFS digest.
      npmRoots.push({ specifier: mod.specifier, packageId: null, resolvedPath: true });
    } else {
      unknown.push(mod.specifier);
    }
  }

  // The bundled npm files. A file that parses as a package manifest with a
  // name and a version is that package's own package.json.
  const packageJsons = {};
  const strayManifests = [];
  const fileDigests = [];
  for (const mod of vfs) {
    const digest = sha256(mod.source);
    fileDigests.push(digest);
    const text = mod.source.toString('utf8');
    if (!text.trimStart().startsWith('{')) continue;
    let json;
    try { json = JSON.parse(text); } catch { continue; }
    if (!json || typeof json.name !== 'string' || typeof json.version !== 'string') continue;
    const id = `${json.name}@${json.version}`;
    if (packageJsons[id] && packageJsons[id] !== digest) strayManifests.push(`${id} (second, different manifest)`);
    packageJsons[id] = packageJsons[id] || digest;
  }
  fileDigests.sort();

  const entrypoint = parsed.modules.length > 0 ? parsed.modules[0].specifier : null;
  const metadataEntrypoint = metadata ? metadata.toString('utf8', 0, Math.min(metadata.length, 512)) : '';

  return {
    bundleSha256: parsed.sha256,
    byteLength: parsed.byteLength,
    format: parsed.magic,
    runtimeEszipVersion,
    entrypoint,
    metadataPresent: metadata !== null,
    metadataNamesEntrypoint: Boolean(entrypoint) && metadataEntrypoint.startsWith(entrypoint),
    localModules: local,
    remoteModules: remote,
    npmRoots,
    npmRequirements: npmRequirements.sort(),
    npmPackages: parsed.packages.map((pkg) => ({
      id: pkg.id,
      name: pkg.name,
      version: pkg.version,
      dependencies: pkg.dependencies.map((dep) => dep.id).sort(),
    })).sort((a, b) => a.id.localeCompare(b.id)),
    npmPackageJsonSha256: packageJsons,
    strayManifests,
    npmFileCount: fileDigests.length,
    npmContentSha256: fileDigests.length ? sha256(fileDigests.join('\n')) : null,
    unknownModules: unknown,
    unreadableInputs,
  };
}

/** Lock entry -> { name, version, children:Set<lockKey>, optional:Set<lockKey> } */
function indexLock(lock) {
  const npm = (lock && lock.npm) || {};
  const byName = new Map();
  for (const key of Object.keys(npm)) {
    const parsed = parsePackageId(key);
    if (!parsed) continue;
    if (!byName.has(parsed.name)) byName.set(parsed.name, []);
    byName.get(parsed.name).push(key);
  }
  const resolveDep = (dep) => {
    if (npm[dep]) return dep;
    const at = dep.lastIndexOf('@');
    if (at > 0) {
      const candidates = Object.keys(npm).filter((key) => key === dep || key.startsWith(`${dep}_`));
      if (candidates.length === 1) return candidates[0];
    }
    const named = byName.get(dep) || [];
    return named.length === 1 ? named[0] : null;
  };
  const index = new Map();
  for (const [key, entry] of Object.entries(npm)) {
    const parsed = parsePackageId(key);
    const required = new Set((entry.dependencies || []).map(resolveDep));
    const optional = new Set((entry.optionalDependencies || []).map(resolveDep));
    index.set(key, { ...parsed, integrity: entry.integrity || null, required, optional });
  }
  return { index, remote: (lock && lock.remote) || {} };
}

const sortedSet = (values) => [...new Set(values)].sort();

/**
 * The repository prefix the bundle's local specifiers are relative to, derived
 * from the entrypoint: the entrypoint must be a whole-segment suffix of
 * `supabase/functions/<fn>/index.ts` that still names the function directory.
 * Returns null when the entrypoint does not identify this function.
 */
function resolveLocalRoot(entrypoint, functionName) {
  if (!isRelativeModulePath(entrypoint) || !functionName) return null;
  const repoEntry = `supabase/functions/${functionName}/index.ts`;
  const tail = `${functionName}/index.ts`;
  if (entrypoint !== tail && !entrypoint.endsWith(`/${tail}`)) return null;
  if (repoEntry !== entrypoint && !repoEntry.endsWith(`/${entrypoint}`)) return null;
  return repoEntry.slice(0, repoEntry.length - entrypoint.length);
}

/** specifier -> repository path for every local module, or null when the root is unknown. */
function localRepoPaths(summary, functionName) {
  const prefix = resolveLocalRoot(summary && summary.entrypoint, functionName);
  if (prefix === null) return null;
  const out = {};
  for (const specifier of Object.keys(summary.localModules)) out[specifier] = `${prefix}${specifier}`;
  return out;
}

/**
 * The gate. Returns { ok, problems[], facts } and never throws for evidence
 * problems: those are reported and fail the verdict.
 */
function evaluateBundle({
  functionName,
  summary,
  lock,
  governedSupabaseJsVersion,
  certification,
  manifestFunction,
  candidateFileSha256,
}) {
  const problems = [];
  const fail = (code, detail) => problems.push({ code, detail });

  if (!summary) {
    fail('EVIDENCE_MISSING', 'no bundle summary');
    return { ok: false, problems };
  }
  if (!functionName || !/^[a-z0-9][a-z0-9-]*$/.test(functionName)) fail('FUNCTION_IDENTITY', `invalid function name ${JSON.stringify(functionName)}`);

  // 1. Function identity.
  const expectedEntry = `functions/${functionName}/index.ts`;
  const repoPaths = localRepoPaths(summary, functionName);
  if (!repoPaths) fail('FUNCTION_IDENTITY', `bundle entrypoint ${JSON.stringify(summary.entrypoint)} does not identify supabase/${expectedEntry}`);
  if (!summary.metadataPresent) fail('EVIDENCE_MISSING', 'edge-runtime metadata is absent from the bundle');
  else if (!summary.metadataNamesEntrypoint) fail('FUNCTION_IDENTITY', 'edge-runtime metadata names a different entrypoint');
  if (!SUPPORTED_RUNTIME_ESZIP_VERSIONS.has(summary.runtimeEszipVersion)) {
    fail('UNSUPPORTED_FORMAT', `edge-runtime eszip version ${JSON.stringify(summary.runtimeEszipVersion)} is not certified`);
  }
  if (!manifestFunction) fail('FUNCTION_IDENTITY', `${functionName} is not a governed function in config/edge-function-manifest.json`);
  else if (manifestFunction.entry !== `supabase/${expectedEntry}`) fail('FUNCTION_IDENTITY', `manifest entry ${manifestFunction.entry} does not match ${expectedEntry}`);
  const certified = certification && certification.functions ? certification.functions[functionName] : undefined;
  if (!certified) fail('FUNCTION_NOT_CERTIFIED', `${functionName} has no record in the bundle certification`);
  if (summary.unknownModules.length) fail('UNKNOWN_MODULE', `unrecognised bundle entries: ${summary.unknownModules.slice(0, 5).join(', ')}`);
  if ((summary.unreadableInputs || []).length) fail('EVIDENCE_MISSING', `no verifiable source input for: ${summary.unreadableInputs.slice(0, 5).join(', ')}`);

  // 2. Candidate source identity: every bundled local module is the candidate's
  // byte-identical file AND the governed manifest's recorded file.
  // The manifest may list more bundle-graph files than the eszip carries (the
  // transpiler drops type-only imports), never fewer: a bundled file the
  // manifest does not place in the bundle graph is unexplained code.
  const manifestRecords = new Map(((manifestFunction && manifestFunction.files) || []).map((f) => [f.path, f]));
  const manifestFiles = new Map([...manifestRecords].map(([p, f]) => [p, f.sha256]));
  const localPaths = Object.keys(summary.localModules).sort();
  if (localPaths.length === 0) fail('EVIDENCE_MISSING', 'the bundle contains no local function source');
  for (const specifier of repoPaths ? localPaths : []) {
    const repoPath = repoPaths[specifier];
    const bundled = summary.localModules[specifier];
    if (!repoPath.startsWith('supabase/')) {
      fail('SOURCE_IDENTITY', `${specifier} resolves to ${repoPath}, outside supabase/`);
      continue;
    }
    const candidate = candidateFileSha256 ? candidateFileSha256[repoPath] : undefined;
    if (!candidate) fail('SOURCE_IDENTITY', `${repoPath} is in the bundle but not in the candidate tree`);
    else if (candidate !== bundled) fail('SOURCE_IDENTITY', `${repoPath} bundled bytes differ from the candidate tree`);
    if (manifestFunction) {
      const recorded = manifestFiles.get(repoPath);
      if (!recorded) fail('SOURCE_IDENTITY', `${repoPath} is bundled but not recorded in the edge-function manifest`);
      else if (recorded !== bundled) fail('SOURCE_IDENTITY', `${repoPath} bundled bytes differ from the edge-function manifest`);
      else if (manifestRecords.get(repoPath).bundle !== true) fail('SOURCE_IDENTITY', `${repoPath} is bundled but the edge-function manifest records it outside the bundle graph`);
    }
  }

  // 3. Remote modules must be the lock's exact bytes.
  const { index, remote } = indexLock(lock);
  for (const [url, digest] of Object.entries(summary.remoteModules)) {
    if (!remote[url]) fail('UNCERTIFIED_REMOTE', `${url} is not in the certified lock`);
    else if (remote[url] !== digest) fail('REMOTE_INTEGRITY', `${url} bytes differ from the certified lock`);
  }

  // 4. npm graph: every package and edge is the certified lock's.
  const bundleIds = summary.npmPackages.map((pkg) => pkg.id);
  for (const pkg of summary.npmPackages) {
    const certifiedPkg = index.get(pkg.id);
    if (!certifiedPkg) {
      fail('UNCERTIFIED_VERSION', `${pkg.id} is not in the certified lock`);
      continue;
    }
    for (const child of pkg.dependencies) {
      if (!certifiedPkg.required.has(child) && !certifiedPkg.optional.has(child)) {
        fail('GRAPH_MISMATCH', `${pkg.id} -> ${child} is not a certified edge`);
      }
    }
    for (const child of certifiedPkg.required) {
      if (!child || !pkg.dependencies.includes(child)) fail('GRAPH_MISMATCH', `${pkg.id} is missing its certified dependency ${child}`);
    }
  }
  for (const root of summary.npmRoots) {
    if (root.resolvedPath) continue;
    if (!root.packageId) fail('EVIDENCE_MISSING', `${root.specifier} has no resolved package`);
  }

  // 5. The governed Supabase SDK version, directly and for every sub-package.
  for (const pkg of summary.npmPackages) {
    if (pkg.name.startsWith('@supabase/') && pkg.name.endsWith('-js') && pkg.version !== governedSupabaseJsVersion) {
      fail('UNCERTIFIED_VERSION', `${pkg.id} is not the governed ${governedSupabaseJsVersion}`);
    }
  }
  const declared = [
    ...summary.npmRoots.filter((root) => !root.resolvedPath).map((root) => root.specifier),
    ...(summary.npmRequirements || []),
  ];
  for (const specifier of declared) {
    const m = /^(?:npm:)?(@supabase\/[a-z-]+-js)@(.+)$/.exec(specifier);
    if (m && m[2] !== governedSupabaseJsVersion) fail('UNCERTIFIED_VERSION', `${specifier} is not the governed exact specifier`);
  }
  for (const root of summary.npmRoots) {
    if (root.resolvedPath || !root.packageId) continue;
    const resolved = parsePackageId(root.packageId);
    const requested = /^(?:npm:)?(@?[^@]+)@(.+)$/.exec(root.specifier);
    if (!resolved || !requested || resolved.name !== requested[1]) {
      fail('GRAPH_MISMATCH', `${root.specifier} resolved to ${root.packageId}`);
    }
  }

  // 6. Bundled npm files: each package's manifest is present and nothing else
  // claims to be a package.
  const manifestIds = Object.keys(summary.npmPackageJsonSha256).sort();
  for (const id of bundleIds) {
    const bare = parsePackageId(id);
    const plain = bare ? `${bare.name}@${bare.version}` : id;
    if (!summary.npmPackageJsonSha256[plain]) fail('EVIDENCE_MISSING', `${id} has no bundled package.json`);
  }
  const bundlePlainIds = new Set(bundleIds.map((id) => { const p = parsePackageId(id); return p ? `${p.name}@${p.version}` : id; }));
  for (const id of manifestIds) {
    if (!bundlePlainIds.has(id)) fail('GRAPH_MISMATCH', `bundled files include ${id}, which the resolution snapshot does not list`);
  }
  if (summary.strayManifests.length) fail('GRAPH_MISMATCH', `conflicting package manifests: ${summary.strayManifests.join(', ')}`);
  if (bundleIds.length > 0 && !summary.npmContentSha256) fail('EVIDENCE_MISSING', 'npm packages are resolved but no npm files are bundled');
  if (bundleIds.length === 0 && summary.npmFileCount > 0) fail('GRAPH_MISMATCH', 'npm files are bundled without a resolution snapshot');

  // 7. The certified bundle record: graph shape and content digests.
  if (certified) {
    const expectedPackages = sortedSet(certified.npmPackages || []);
    const actualPackages = sortedSet(bundleIds);
    if (JSON.stringify(expectedPackages) !== JSON.stringify(actualPackages)) {
      fail('GRAPH_MISMATCH', `package set ${JSON.stringify(actualPackages)} differs from certified ${JSON.stringify(expectedPackages)}`);
    }
    const expectedRoots = sortedSet(certified.npmRoots || []);
    const actualRoots = sortedSet(summary.npmRoots.filter((r) => !r.resolvedPath).map((r) => r.specifier));
    if (JSON.stringify(expectedRoots) !== JSON.stringify(actualRoots)) {
      fail('GRAPH_MISMATCH', `npm roots ${JSON.stringify(actualRoots)} differ from certified ${JSON.stringify(expectedRoots)}`);
    }
    const graphKey = certified.npmContent || null;
    const content = graphKey && certification.npmContent ? certification.npmContent[graphKey] : null;
    if (actualPackages.length > 0) {
      if (!content) fail('FUNCTION_NOT_CERTIFIED', `no certified npm content record for ${functionName}`);
      else {
        if (content.npmContentSha256 !== summary.npmContentSha256) fail('CONTENT_INTEGRITY', `bundled npm file digest ${summary.npmContentSha256} differs from certified ${content.npmContentSha256}`);
        if (content.npmFileCount !== summary.npmFileCount) fail('CONTENT_INTEGRITY', `bundled npm file count ${summary.npmFileCount} differs from certified ${content.npmFileCount}`);
        for (const [id, digest] of Object.entries(content.packageJsonSha256 || {})) {
          if (summary.npmPackageJsonSha256[id] !== digest) fail('CONTENT_INTEGRITY', `${id} package.json digest differs from certified`);
        }
      }
    } else if (graphKey) {
      fail('GRAPH_MISMATCH', `${functionName} is certified with npm content but bundles no npm package`);
    }
  }

  return {
    ok: problems.length === 0,
    problems,
    facts: {
      functionName,
      bundleSha256: summary.bundleSha256,
      localRoot: repoPaths ? resolveLocalRoot(summary.entrypoint, functionName) : null,
      manifestBundleHash: manifestFunction ? manifestFunction.bundleHash : null,
      localModules: localPaths.length,
      remoteModules: Object.keys(summary.remoteModules).length,
      npmPackages: bundleIds,
      npmContentSha256: summary.npmContentSha256,
    },
  };
}

/**
 * The certification records for a set of fresh bundles, keyed by function.
 * Functions whose bundles share the same npm roots must carry byte-identical
 * npm content; a difference is refused, never merged.
 */
function buildCertificationRecords(summariesByFunction) {
  const npmContent = {};
  const functions = {};
  for (const fn of Object.keys(summariesByFunction).sort()) {
    const s = summariesByFunction[fn];
    const roots = sortedSet(s.npmRoots.filter((r) => !r.resolvedPath).map((r) => r.specifier));
    const packages = s.npmPackages.map((p) => p.id).sort();
    let key = null;
    if (packages.length) {
      key = roots.join('+');
      const record = {
        npmPackages: packages,
        npmFileCount: s.npmFileCount,
        npmContentSha256: s.npmContentSha256,
        packageJsonSha256: s.npmPackageJsonSha256,
      };
      if (npmContent[key] && JSON.stringify(npmContent[key]) !== JSON.stringify(record)) {
        const error = new Error(`two bundles with npm roots ${key} carry different npm content`);
        error.code = 'CONFLICTING_NPM_CONTENT';
        throw error;
      }
      npmContent[key] = record;
    }
    functions[fn] = { npmRoots: roots, npmPackages: packages, npmContent: key };
  }
  return { npmContent, functions };
}

module.exports = {
  BundleFormatError,
  buildCertificationRecords,
  EZBR_BROTLI_PARAMS,
  assertDeployReport,
  expectedEzbrFromReport,
  ezbrBody,
  ezbrSha256,
  METADATA_KEY,
  VERSION_KEY,
  evaluateBundle,
  indexLock,
  localRepoPaths,
  resolveLocalRoot,
  parseEszip,
  parsePackageId,
  sha256,
  summarizeBundle,
};
