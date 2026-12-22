// B42-RECOVERY-02 -- orphan media whose storage row has no recorded owner.
//
// Runs the REAL migration SQL in an in-memory Postgres. The earlier rule
// (20260916130553) could only attribute an object through storage.objects.owner,
// so an object uploaded without that column under a deleted account's own folder
// was never listed. Path attribution closes that, and must never widen to a live
// account, a system asset, an unknown folder, referenced media, or a fresh upload.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

const DIR = path.resolve(__dirname, '..', 'supabase', 'migrations');
const BASE = '20260916130553_build33_orphan_owner_media_reconciliation_rpc.sql';
const NEXT = '20261222120000_orphan_media_path_attribution.sql';
const LIVE = '11111111-1111-4111-8111-111111111111';
const DEAD = '22222222-2222-4222-8222-222222222222';

const REFERENCE_COLUMNS = {
  saved_scans: ['storage_path', 'image_uri'],
  look_items: ['storage_path', 'image_url'],
  dressing_room_items: ['storage_path', 'image_url'],
  inspiration_items: ['storage_path'],
  outfit_decision_option_items: ['storage_path', 'image_url'],
  dressing_rooms: ['cover_image_url'],
  looks: ['cover_image_url'],
  wardrobe_utility_items: ['image_uri'],
};

async function setup() {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create schema auth; create schema storage;
    create table auth.users(id uuid primary key);
    create table storage.objects(bucket_id text, name text, owner uuid, metadata jsonb default '{"size":10}', created_at timestamptz default now() - interval '90 days');
    ${Object.entries(REFERENCE_COLUMNS).map(([t, c]) => `create table public.${t}(${c.map((x) => `${x} text`).join(',')});`).join('\n')}
    insert into auth.users values ('${LIVE}');`);
  for (const file of [BASE, NEXT]) {
    const full = path.join(DIR, file);
    if (fs.existsSync(full)) await db.exec(fs.readFileSync(full, 'utf8'));
  }
  const put = (name, owner = null, extra = {}) => db.query(
    `insert into storage.objects(bucket_id,name,owner,created_at) values($1,$2,$3,now() - $4::interval)`,
    [extra.bucket ?? 'style-library-images', name, owner, extra.age ?? '90 days'],
  );
  const list = async (limit = 1000, after = null) => (await db.query(
    `select object_name, owner_prefix from public.list_orphan_owner_media('style-library-images',$1,$2)`, [limit, after],
  )).rows;
  return { db, put, list };
}

test('an ownerless object in a deleted account\'s own folder is listed', async () => {
  const { put, list } = await setup();
  for (const folder of ['scans', 'inspirations', 'saved-scans', 'closet']) await put(`${DEAD}/${folder}/a.jpg`);
  const rows = await list();
  assert.equal(rows.length, 4);
  assert.ok(rows.every((r) => r.owner_prefix === DEAD.slice(0, 8)));
});

test('nothing belonging to a live account is ever listed', async () => {
  const { put, list } = await setup();
  await put(`${LIVE}/scans/no-owner.jpg`);
  await put(`${LIVE}/scans/own.jpg`, LIVE);
  await put(`${LIVE.toUpperCase()}/scans/case.jpg`);
  await put(`${LIVE}/scans/dead-uploader.jpg`, DEAD);
  await put(`${DEAD}/scans/live-uploader.jpg`, LIVE);
  assert.deepEqual(await list(), []);
});

test('objects that cannot be attributed stay out of scope', async () => {
  const { put, list } = await setup();
  await put('shared/logo.png');
  await put('not-a-uuid/scans/a.jpg');
  await put(`${DEAD}/unknown-folder/a.jpg`);
  await put(`${DEAD}/a.jpg`);
  await put(`${DEAD}/scans/nested/a.jpg`);
  await put(`${DEAD}/scans/other-bucket.jpg`, null, { bucket: 'legal-documents' });
  assert.deepEqual(await list(), []);
});

test('an ownerless upload younger than 30 days is left alone', async () => {
  const { put, list } = await setup();
  await put(`${DEAD}/scans/new.jpg`, null, { age: '29 days' });
  await put(`${DEAD}/scans/old.jpg`, null, { age: '31 days' });
  assert.deepEqual((await list()).map((r) => r.object_name), [`${DEAD}/scans/old.jpg`]);
});

test('media still referenced anywhere is preserved, by path or by URL', async () => {
  const { db, put, list } = await setup();
  let i = 0;
  for (const [table, columns] of Object.entries(REFERENCE_COLUMNS)) {
    for (const column of columns) {
      const name = `${DEAD}/scans/ref-${i += 1}.jpg`;
      await put(name);
      await db.query(`insert into public.${table}(${column}) values($1)`, [i % 2 ? name : `https://x.test/object/public/style-library-images/${name}`]);
    }
  }
  assert.equal(i, 12);
  assert.deepEqual(await list(), []);
});

test('the original recorded-owner rule still works, and paging loses nothing', async () => {
  const { put, list } = await setup();
  for (let i = 0; i < 7; i += 1) await put(`${DEAD}/scans/${i}.jpg`, i % 2 ? DEAD : null);
  const seen = [];
  for (let after = null; ;) {
    const page = await list(3, after);
    if (!page.length) break;
    seen.push(...page.map((r) => r.object_name));
    after = page.at(-1).object_name;
  }
  assert.equal(seen.length, 7);
  assert.equal(new Set(seen).size, 7);
});

test('clients cannot call it and other buckets are refused', async () => {
  const { db } = await setup();
  const can = async (role) => (await db.query(`select has_function_privilege($1,'public.list_orphan_owner_media(text,integer,text)','EXECUTE') v`, [role])).rows[0].v;
  assert.equal(await can('anon'), false);
  assert.equal(await can('authenticated'), false);
  assert.equal(await can('service_role'), true);
  await assert.rejects(db.query(`select * from public.list_orphan_owner_media('legal-documents',10,null)`), /not sweepable/);
});
