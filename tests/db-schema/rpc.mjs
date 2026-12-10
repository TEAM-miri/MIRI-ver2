import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const db = await PGlite.create();
const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';
const source = 'She ran to the station before the storm.';
const entry = { lemma: 'run', surface_form: 'ran', context_meaning: '달리다', example_sentence: source };
let passed = 0, failed = 0;
async function check(name, action) {
  try { await action(); passed++; console.log('PASS ' + name); }
  catch (error) { failed++; console.error('FAIL ' + name + ': ' + error.message); }
}
async function asUser(id, action) {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
  await db.exec('set role authenticated');
  try { return await action(); } finally { await db.exec('reset role'); }
}
async function page(id, text = source, language = 'en') {
  return asUser(id, async () => (await db.query('select * from upsert_source_page($1,$2,$2)', [language, text])).rows[0].page_id);
}
async function create(id, pageId, entries = [entry], version = 'v1') {
  return asUser(id, async () => (await db.query(
    "select * from create_vocab_list($1,'test-model',$2,$3::jsonb,'ko','beginner',3)",
    [pageId, version, JSON.stringify(entries)])).rows[0]);
}
try {
  await db.exec(`create role anon; create role authenticated;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
    $$ select coalesce(nullif(current_setting('request.jwt.claim.sub',true),''), nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid $$;
    grant usage on schema auth, public to authenticated;
    grant execute on function auth.uid() to authenticated;`);
  const directory = new URL('../../database/supabase/migrations/', import.meta.url);
  for (const name of readdirSync(directory).filter(n => n.endsWith('.sql')).sort()) {
    if (process.argv.includes('--upstream') && name.includes('hardening')) continue;
    await db.exec(readFileSync(new URL(name, directory), 'utf8'));
  }
  if (!process.argv.includes('--upstream')) {
    await check('imported SQL scenario suite passes and rolls back all fixture users', async () => {
      const batches = await db.exec(readFileSync(new URL('../../database/tests/rpc_test.sql', import.meta.url), 'utf8'));
      const rows = batches.flatMap(batch => batch.rows).filter(row => 'test' in row && 'ok' in row);
      assert.ok(rows.length >= 20);
      assert.deepEqual(rows.filter(row => !row.ok), []);
      assert.equal((await db.query('select count(*)::int n from auth.users')).rows[0].n, 0);
      console.log(`  ${rows.length} imported SQL assertions passed`);
    });
  }
  await db.query('insert into auth.users values ($1),($2)', [A, B]);
  const pageA = await page(A), pageB = await page(B);
  const listA = await create(A, pageA);

  await check('same user reuses the same generation and list', async () => {
    const result = await create(A, pageA, null);
    assert.equal(result.list_id, listA.list_id);
    assert.equal(result.cache_hit, true);
  });
  await check('user B cannot consume user A supplied cache entries', async () => {
    const cache = await asUser(B, () => db.query(
      "select * from get_cached_generation($1,'test-model','v1','ko','beginner',3)", [pageB]));
    assert.equal(cache.rows[0].cache_hit, false);
    const result = await create(B, pageB, [{ ...entry, context_meaning: 'B meaning' }]);
    assert.notEqual(result.generation_id, listA.generation_id);
  });
  await check('foreign page cannot be used by create or cache RPC', async () => {
    await assert.rejects(() => create(B, pageA), /PAGE_NOT_FOUND/);
    await assert.rejects(() => asUser(B, () => db.query(
      "select * from get_cached_generation($1,'test-model','v1')", [pageA])), /PAGE_NOT_FOUND/);
  });
  await check('numeric and whitespace-only fields are rejected atomically', async () => {
    const before = (await db.query('select count(*)::int n from llm_generations')).rows[0].n;
    await assert.rejects(() => create(A, pageA, [{ ...entry, context_meaning: 123 }], 'numeric'), /INVALID_ENTRY/);
    await assert.rejects(() => create(A, pageA, [{ ...entry, example_sentence: '\n\t' }], 'blank'), /INVALID_ENTRY/);
    assert.equal((await db.query('select count(*)::int n from llm_generations')).rows[0].n, before);
  });
  await check('a bad later entry rolls back the entire list and cache', async () => {
    const before = (await db.query('select count(*)::int n from vocab_lists')).rows[0].n;
    await assert.rejects(() => create(A, pageA, [entry, { lemma: 'bad' }], 'rollback'), /INVALID_ENTRY/);
    assert.equal((await db.query('select count(*)::int n from vocab_lists')).rows[0].n, before);
    assert.equal((await db.query("select count(*)::int n from llm_generations where prompt_version='rollback'")).rows[0].n, 0);
  });
  await check('invalid settings fail before returning a misleading cache miss', async () => {
    await assert.rejects(() => asUser(A, () => db.query(
      "select * from get_cached_generation($1,'test-model','v1','ko','invalid',0)", [pageA])), /INVALID_SETTINGS/);
  });
  await check('same text cannot silently change source language', async () => {
    await assert.rejects(() => page(A, source, 'ja'), /LANGUAGE_MISMATCH/);
  });
  await check('caller cannot mark their own meaning as independently checked', async () => {
    const result = await create(A, pageA, [{ ...entry, meaning_check: 'pass' }], 'quality');
    const saved = (await db.query('select meaning_check from vocab_entries where list_id=$1', [result.list_id])).rows;
    assert.equal(saved[0].meaning_check, 'unchecked');
  });
  await check('save checks ownership and preserves the first save timestamp', async () => {
    await assert.rejects(() => asUser(B, () => db.query('select * from save_vocab_list($1)', [listA.list_id])), /LIST_NOT_FOUND/);
    const first = await asUser(A, () => db.query("select * from save_vocab_list($1,'Saved')", [listA.list_id]));
    const again = await asUser(A, () => db.query('select * from save_vocab_list($1)', [listA.list_id]));
    assert.deepEqual(first.rows, again.rows);
  });
  await check('unauthenticated role cannot execute write RPCs', async () => {
    await db.exec('set role anon');
    try { await assert.rejects(() => db.query('select * from save_vocab_list($1)', [listA.list_id]), e => e.code === '42501'); }
    finally { await db.exec('reset role'); }
  });
  await check('account deletion removes private cache without breaking list foreign keys', async () => {
    await db.query('delete from auth.users where id=$1', [B]);
    assert.equal((await db.query('select count(*)::int n from vocab_lists where user_id=$1', [B])).rows[0].n, 0);
  });
  console.log(`${passed}/${passed + failed} RPC checks passed`);
  if (failed) process.exitCode = 1;
} finally { await db.close(); }
